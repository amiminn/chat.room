// Pure helpers ported from tera-api (src/utils/format.ts). No Worker/Bun APIs.

export const normalizeRemotePath = (input?: string): string => {
  if (!input || !input.trim()) return "/";

  const parts: string[] = [];

  for (const part of input.trim().replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }

  return parts.length ? `/${parts.join("/")}` : "/";
};

export const joinRemotePath = (directory: string, fileName: string): string => {
  const dir = normalizeRemotePath(directory);
  const name = fileName.trim().replace(/\\/g, "/").split("/").pop() ?? "";

  if (!name || name === "." || name === "..") {
    throw new Error("Invalid file name.");
  }

  return dir === "/" ? `/${name}` : `${dir}/${name}`;
};

export const generateDpLogId = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(10));

  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
};

/** RC4 signature (base64) of sign1 keyed by sign3, as the TeraBox web client does. */
export const generateRc4Sign = (key: string, message: string): string => {
  if (!key || !message) {
    throw new Error("sign3/sign1 missing while building download signature.");
  }

  const state = new Uint8Array(256);
  const keyBytes = new Uint8Array(256);

  for (let i = 0; i < 256; i += 1) {
    keyBytes[i] = key.charCodeAt(i % key.length);
    state[i] = i;
  }

  let j = 0;

  for (let i = 0; i < 256; i += 1) {
    j = (j + state[i]! + keyBytes[i]!) % 256;
    [state[i], state[j]] = [state[j]!, state[i]!];
  }

  let i = 0;

  j = 0;

  let out = "";

  for (let q = 0; q < message.length; q += 1) {
    i = (i + 1) % 256;
    j = (j + state[i]!) % 256;
    [state[i], state[j]] = [state[j]!, state[i]!];
    out += String.fromCharCode(
      message.charCodeAt(q) ^ state[(state[i]! + state[j]!) % 256]!,
    );
  }

  return btoa(out);
};

export type TeraBoxErrnoInfo = {
  message: string;
  statusCode: number;
  isTokenExpired: boolean;
};

export const resolveTeraBoxErrno = (
  errno: number,
  errmsg?: string,
): TeraBoxErrnoInfo => {
  switch (errno) {
    case -6:
      return {
        message: "TeraBox auth failed (errno -6): TERABOX_NDUS is invalid or expired.",
        statusCode: 401,
        isTokenExpired: false,
      };
    case 4000023:
    case -19:
    case 111:
    case 112:
      return {
        message: `TeraBox jsToken is invalid or expired (errno ${errno}).`,
        statusCode: 401,
        isTokenExpired: true,
      };
    case -7:
      return {
        message: "TeraBox rejected the path or file name (errno -7).",
        statusCode: 400,
        isTokenExpired: false,
      };
    case -8:
      return {
        message: "File or folder already exists in TeraBox (errno -8).",
        statusCode: 409,
        isTokenExpired: false,
      };
    case -9:
    case 31066:
      return {
        message: "File or folder not found in TeraBox (errno -9).",
        statusCode: 404,
        isTokenExpired: false,
      };
    case -10:
      return {
        message: "TeraBox storage quota is full (errno -10).",
        statusCode: 507,
        isTokenExpired: false,
      };
    default:
      return {
        message: errmsg
          ? `TeraBox API error (errno ${errno}): ${errmsg}`
          : `TeraBox API returned error code ${errno}.`,
        statusCode: 502,
        isTokenExpired: false,
      };
  }
};

/** Safe display name: no path separators, control chars, or reserved TeraBox characters. */
export const sanitizeFileName = (raw: string, maxLength = 120): string => {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");

  if (!cleaned) return "file";

  if (cleaned.length <= maxLength) return cleaned;

  const dot = cleaned.lastIndexOf(".");
  const ext = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : "";

  return cleaned.slice(0, maxLength - ext.length) + ext;
};
