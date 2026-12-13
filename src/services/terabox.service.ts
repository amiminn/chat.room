import { createHash } from "node:crypto";
import type { Env } from "../types/env.type";
import {
  generateDpLogId,
  generateRc4Sign,
  joinRemotePath,
  normalizeRemotePath,
  resolveTeraBoxErrno,
} from "./terabox.util";

// Worker port of the tera-api TeraBoxService, trimmed to what chat attachments
// need: upload, download stream, folder creation and delete.

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const CHUNK_SIZE = 4 * 1024 * 1024;
const DEFAULT_BASE_URL = "https://dm.1024terabox.com";
const DEFAULT_UPLOAD_URL = "https://c-jp.1024terabox.com";
const DEFAULT_APP_ID = "250528";

export class TeraBoxError extends Error {
  constructor(
    message: string,
    readonly statusCode = 502,
    readonly errno?: number,
  ) {
    super(message);
    this.name = "TeraBoxError";
  }
}

type RawResponse = {
  errno?: number;
  errmsg?: string;
  error_code?: number;
  error_msg?: string;
  [key: string]: unknown;
};

export type RemoteFile = {
  fsId: string;
  path: string;
  size: number;
};

type Session = {
  jsToken: string;
  csrfToken: string;
  baseUrl: string;
  resolved: boolean;
};

// Isolate-scoped cache, keyed by ndus. Lost on isolate recycle; refreshed lazily.
const sessions = new Map<string, Session>();
const ensuredFolders = new Set<string>();

export const isTeraBoxConfigured = (env: Partial<Env>) =>
  Boolean(env.TERABOX_NDUS?.trim());

export class TeraBoxClient {
  private readonly ndus: string;
  private readonly appId: string;
  private readonly browserId: string;
  private readonly bdstoken: string;
  private readonly uploadUrl: string;
  private readonly session: Session;

  constructor(env: Partial<Env>) {
    this.ndus = env.TERABOX_NDUS?.trim() ?? "";

    if (!this.ndus) {
      throw new TeraBoxError("TeraBox is not configured.", 503);
    }

    this.appId = env.TERABOX_APP_ID?.trim() || DEFAULT_APP_ID;
    this.browserId = env.TERABOX_BROWSER_ID?.trim() ?? "";
    this.bdstoken = env.TERABOX_BDSTOKEN?.trim() ?? "";
    this.uploadUrl = (env.TERABOX_UPLOAD_URL?.trim() || DEFAULT_UPLOAD_URL).replace(
      /\/+$/,
      "",
    );

    let session = sessions.get(this.ndus);

    if (!session) {
      session = {
        jsToken: env.TERABOX_JS_TOKEN?.trim() ?? "",
        csrfToken: "",
        baseUrl: (env.TERABOX_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(
          /\/+$/,
          "",
        ),
        resolved: false,
      };
      sessions.set(this.ndus, session);
    }

    this.session = session;
  }

  private cookie() {
    const parts = ["lang=en", `ndus=${this.ndus}`];

    if (this.session.csrfToken) parts.push(`csrfToken=${this.session.csrfToken}`);
    if (this.browserId) parts.push(`browserid=${this.browserId}`);

    return parts.join("; ");
  }

  private headers(extra?: Record<string, string>) {
    return {
      Cookie: this.cookie(),
      "User-Agent": USER_AGENT,
      Referer: `${this.session.baseUrl}/main`,
      Origin: this.session.baseUrl,
      Accept: "application/json, text/plain, */*",
      ...extra,
    };
  }

  private query(jsToken: string, extra?: Record<string, string | number>) {
    const params = new URLSearchParams({
      app_id: this.appId,
      web: "1",
      channel: "dubox",
      clienttype: "0",
      jsToken,
      "dp-logid": generateDpLogId(),
    });

    if (this.bdstoken) params.set("bdstoken", this.bdstoken);

    for (const [key, value] of Object.entries(extra ?? {})) {
      params.set(key, String(value));
    }

    return params;
  }

  private check<T extends RawResponse>(data: T, context: string): T {
    if (typeof data.errno === "number" && data.errno !== 0) {
      const info = resolveTeraBoxErrno(data.errno, data.errmsg);

      throw new TeraBoxError(`${context}: ${info.message}`, info.statusCode, data.errno);
    }

    if (typeof data.error_code === "number" && data.error_code !== 0) {
      throw new TeraBoxError(
        `${context}: ${data.error_msg || `PCS error ${data.error_code}`}`,
        502,
        data.error_code,
      );
    }

    return data;
  }

  private async json<T extends RawResponse>(response: Response, context: string) {
    try {
      return (await response.json()) as T;
    } catch {
      throw new TeraBoxError(
        `${context}: unexpected response (HTTP ${response.status}).`,
        502,
      );
    }
  }

  private captureCsrf(headers: Headers) {
    for (const raw of headers.getSetCookie?.() ?? []) {
      const pair = raw.split(";")[0] ?? "";

      if (pair.startsWith("csrfToken=")) {
        const value = pair.slice("csrfToken=".length).trim();

        if (value) this.session.csrfToken = value;
      }
    }
  }

  /** Extracts jsToken from /main using the ndus cookie, following cluster redirects. */
  async refreshJsToken() {
    let url = `${this.session.baseUrl}/main`;
    let response: Response | null = null;

    for (let hop = 0; hop < 5; hop += 1) {
      const res = await fetch(url, {
        headers: {
          Cookie: this.cookie(),
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
        redirect: "manual",
      });

      this.captureCsrf(res.headers);

      const location = res.headers.get("location");

      if (res.status >= 300 && res.status < 400 && location) {
        const next = new URL(location, url);

        this.session.baseUrl = next.origin;
        url = next.toString();
        continue;
      }

      response = res;
      break;
    }

    this.session.resolved = true;

    if (!response?.ok) {
      throw new TeraBoxError(
        `Could not load TeraBox session page (HTTP ${response?.status ?? "redirect loop"}).`,
        502,
      );
    }

    const html = await response.text();

    for (const pattern of [
      /fn%28%22([A-Za-z0-9]+)%22%29/,
      /window\.jsToken\s*=\s*["']([A-Za-z0-9]+)["']/,
      /fn\s*\(\s*["']([A-Za-z0-9]+)["']\s*\)/,
    ]) {
      const match = html.match(pattern);

      if (match?.[1]) {
        this.session.jsToken = match[1];
        return match[1];
      }
    }

    throw new TeraBoxError(
      "Could not extract jsToken. TERABOX_NDUS may be expired; set TERABOX_JS_TOKEN manually.",
      401,
    );
  }

  private async ensureJsToken() {
    const { jsToken, resolved } = this.session;

    if (jsToken && resolved) return jsToken;

    if (jsToken) {
      try {
        await this.refreshJsToken();
      } catch {
        this.session.jsToken = jsToken;
        this.session.resolved = true;
      }

      return this.session.jsToken;
    }

    return this.refreshJsToken();
  }

  private async withTokenRetry<T>(fn: (jsToken: string) => Promise<T>) {
    const token = await this.ensureJsToken();

    try {
      return await fn(token);
    } catch (error) {
      if (
        error instanceof TeraBoxError &&
        error.errno !== undefined &&
        resolveTeraBoxErrno(error.errno).isTokenExpired
      ) {
        return fn(await this.refreshJsToken());
      }

      throw error;
    }
  }

  private async homeInfo() {
    const token = await this.ensureJsToken();
    const response = await fetch(
      `${this.session.baseUrl}/api/home/info?${this.query(token)}`,
      { headers: this.headers() },
    );
    const json = await this.json<RawResponse & { data?: Record<string, unknown> }>(
      response,
      "Could not read TeraBox session info",
    );

    this.check(json, "Could not read TeraBox session info");

    const data = json.data ?? {};

    return {
      sign1: String(data.sign1 ?? ""),
      sign3: String(data.sign3 ?? ""),
      timestamp: Number(data.timestamp ?? Math.floor(Date.now() / 1000)),
    };
  }

  /** Creates a folder; "already exists" is not an error. Cached per isolate. */
  async ensureFolder(folderPath: string) {
    const target = normalizeRemotePath(folderPath);

    if (target === "/" || ensuredFolders.has(target)) return;

    await this.withTokenRetry(async (jsToken) => {
      const response = await fetch(
        `${this.session.baseUrl}/api/create?${this.query(jsToken, { a: "commit" })}`,
        {
          method: "POST",
          headers: this.headers({
            "Content-Type": "application/x-www-form-urlencoded",
          }),
          body: new URLSearchParams({
            path: target,
            isdir: "1",
            size: "0",
            block_list: "[]",
            local_mtime: String(Math.floor(Date.now() / 1000)),
            rtype: "0",
          }),
        },
      );
      const json = await this.json<RawResponse>(response, "Could not create folder");

      if (json.errno !== -8) this.check(json, `Could not create folder "${target}"`);
    });

    ensuredFolders.add(target);
  }

  /** precreate -> superfile2 (4 MB chunks) -> create. */
  async uploadFile(options: {
    file: Blob;
    directory: string;
    fileName: string;
  }): Promise<RemoteFile> {
    const { file } = options;

    if (file.size <= 0) throw new TeraBoxError("File is empty.", 400);

    const directory = normalizeRemotePath(options.directory);
    const remotePath = joinRemotePath(directory, options.fileName);
    const mtime = String(Math.floor(Date.now() / 1000));
    const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
    const md5s: string[] = [];

    for (let index = 0; index < totalChunks; index += 1) {
      const chunk = await file
        .slice(index * CHUNK_SIZE, Math.min((index + 1) * CHUNK_SIZE, file.size))
        .arrayBuffer();

      md5s.push(createHash("md5").update(new Uint8Array(chunk)).digest("hex"));
    }

    await this.ensureFolder(directory);

    return this.withTokenRetry(async (jsToken) => {
      const form = { "Content-Type": "application/x-www-form-urlencoded" };
      const base = this.session.baseUrl;

      const precreateRes = await fetch(
        `${base}/api/precreate?${this.query(jsToken)}`,
        {
          method: "POST",
          headers: this.headers(form),
          body: new URLSearchParams({
            path: remotePath,
            autoinit: "1",
            target_path: directory,
            block_list: JSON.stringify(md5s),
            size: String(file.size),
            local_mtime: mtime,
            rtype: "1",
          }),
        },
      );
      const precreate = this.check(
        await this.json<
          RawResponse & {
            uploadid?: string;
            return_type?: number;
            block_list?: number[];
            file_info?: Record<string, unknown>;
          }
        >(precreateRes, "Upload init failed"),
        "Upload init failed",
      );

      if (precreate.return_type === 2 && precreate.file_info) {
        return toRemoteFile(precreate.file_info, remotePath, file.size);
      }

      if (!precreate.uploadid) {
        throw new TeraBoxError("TeraBox returned no uploadid.", 502);
      }

      const blocks = precreate.block_list?.length
        ? precreate.block_list
        : Array.from({ length: totalChunks }, (_, index) => index);
      const finalMd5s = [...md5s];
      const uploadHost = await this.locateUploadHost(remotePath, precreate.uploadid);

      for (const partSeq of blocks) {
        const params = new URLSearchParams({
          method: "upload",
          app_id: this.appId,
          channel: "dubox",
          clienttype: "0",
          web: "1",
          path: remotePath,
          uploadid: precreate.uploadid,
          uploadsign: "0",
          partseq: String(partSeq),
        });
        const body = new FormData();

        body.append(
          "file",
          file.slice(
            partSeq * CHUNK_SIZE,
            Math.min((partSeq + 1) * CHUNK_SIZE, file.size),
          ),
          options.fileName,
        );

        const chunkRes = await fetch(
          `${uploadHost}/rest/2.0/pcs/superfile2?${params}`,
          {
            method: "POST",
            headers: {
              Cookie: this.cookie(),
              "User-Agent": USER_AGENT,
              Referer: `${base}/main`,
              Origin: base,
            },
            body,
          },
        );
        const chunk = this.check(
          await this.json<RawResponse & { md5?: string }>(
            chunkRes,
            `Chunk #${partSeq} upload failed`,
          ),
          `Chunk #${partSeq} upload failed`,
        );

        if (chunk.md5) finalMd5s[partSeq] = chunk.md5;
      }

      const createRes = await fetch(`${base}/api/create?${this.query(jsToken)}`, {
        method: "POST",
        headers: this.headers(form),
        body: new URLSearchParams({
          path: remotePath,
          size: String(file.size),
          uploadid: precreate.uploadid,
          target_path: directory,
          block_list: JSON.stringify(finalMd5s),
          local_mtime: mtime,
          isdir: "0",
          rtype: "1",
        }),
      });
      const created = this.check(
        await this.json<RawResponse>(createRes, "Upload commit failed"),
        "Upload commit failed",
      );

      return toRemoteFile(created, remotePath, file.size);
    });
  }

  /**
   * Asks TeraBox which upload server serves this account/region. The fixed
   * TERABOX_UPLOAD_URL is only a fallback: a wrong region is rejected with
   * "user not exists" by superfile2.
   */
  private async locateUploadHost(path: string, uploadId: string) {
    try {
      const response = await fetch(
        `${this.session.baseUrl}/rest/2.0/pcs/file?${new URLSearchParams({
          method: "locateupload",
          appid: this.appId,
          path,
          uploadid: uploadId,
          upload_version: "2.0",
        })}`,
        { headers: this.headers() },
      );
      const json = (await response.json()) as {
        servers?: Array<{ server?: string }>;
      };
      const host = json.servers
        ?.map((entry) => entry.server ?? "")
        .find((server) => server.startsWith("https://"));

      if (host) return host.replace(/\/+$/, "");
    } catch {
      // Fall through to the configured host.
    }

    return this.uploadUrl;
  }

  private async downloadLink(fsId: string) {
    if (!/^\d+$/.test(fsId)) throw new TeraBoxError("Invalid fsId.", 400);

    const home = await this.homeInfo();

    if (!home.sign1 || !home.sign3) {
      throw new TeraBoxError("TeraBox returned no download signature.", 502);
    }

    const sign = generateRc4Sign(home.sign3, home.sign1);

    return this.withTokenRetry(async (jsToken) => {
      const response = await fetch(
        `${this.session.baseUrl}/api/download?${this.query(jsToken, {
          fidlist: `[${fsId}]`,
          type: "dlink",
          vip: 2,
          sign,
          timestamp: home.timestamp,
          need_speed: 0,
        })}`,
        { headers: this.headers() },
      );
      const json = this.check(
        await this.json<
          RawResponse & { dlink?: Array<{ dlink?: string }> }
        >(response, "Could not create download link"),
        "Could not create download link",
      );
      const link = json.dlink?.[0]?.dlink;

      if (!link) throw new TeraBoxError("Download link not found.", 404);

      return link;
    });
  }

  /** Proxies the file body to the caller; honours Range. */
  async download(fsId: string, range?: string | null) {
    const link = await this.downloadLink(fsId);
    const upstream = await fetch(link, {
      headers: {
        Cookie: this.cookie(),
        "User-Agent": USER_AGENT,
        Referer: `${this.session.baseUrl}/main`,
        ...(range ? { Range: range } : {}),
      },
      redirect: "follow",
    });

    if (!upstream.ok && upstream.status !== 206) {
      throw new TeraBoxError(
        `TeraBox storage refused the download (HTTP ${upstream.status}).`,
        upstream.status === 404 ? 404 : 502,
      );
    }

    return upstream;
  }

  async deleteItems(paths: string[]) {
    const clean = paths.map(normalizeRemotePath).filter((path) => path !== "/");

    if (!clean.length) return;

    await this.withTokenRetry(async (jsToken) => {
      const response = await fetch(
        `${this.session.baseUrl}/api/filemanager?${this.query(jsToken, {
          opera: "delete",
          async: 1,
          ondup: "newcopy",
        })}`,
        {
          method: "POST",
          headers: this.headers({
            "Content-Type": "application/x-www-form-urlencoded",
          }),
          body: new URLSearchParams({ filelist: JSON.stringify(clean) }),
        },
      );

      this.check(
        await this.json<RawResponse>(response, "Delete failed"),
        "Delete failed",
      );
    });
  }
}

const toRemoteFile = (
  raw: Record<string, unknown>,
  fallbackPath: string,
  fallbackSize: number,
): RemoteFile => {
  const fsId = String(raw.fs_id ?? "");

  if (!/^\d+$/.test(fsId)) {
    throw new TeraBoxError("TeraBox returned no file id for the upload.", 502);
  }

  return {
    fsId,
    path: typeof raw.path === "string" && raw.path ? raw.path : fallbackPath,
    size: Number(raw.size) || fallbackSize,
  };
};
