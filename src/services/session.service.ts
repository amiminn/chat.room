import type { Env } from "../types/env.type";

export type GuestSession = {
  guestId: string;
  displayName: string;
};

export type ResolvedSession = {
  session: GuestSession;
  setCookie: string | null;
};

const cookieName = "amiminn_room_guest";
const cookieMaxAgeSeconds = 60 * 60 * 24 * 180;
const encoder = new TextEncoder();

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

const getSecret = (env: Pick<Env, "SESSION_SECRET">) => {
  const secret = env.SESSION_SECRET?.trim();

  if (!secret) {
    throw new Error("SESSION_SECRET is not configured");
  }

  return secret;
};

const importHmacKey = (secret: string) =>
  crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

const signGuestId = async (guestId: string, secret: string) => {
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(guestId));

  return toBase64Url(new Uint8Array(signature));
};

const timingSafeEqual = (left: string, right: string) => {
  if (left.length !== right.length) return false;

  let mismatch = 0;

  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }

  return mismatch === 0;
};

const parseCookies = (cookieHeader: string | null) => {
  const cookies: Record<string, string> = {};

  if (!cookieHeader) return cookies;

  for (const chunk of cookieHeader.split(";")) {
    const separatorIndex = chunk.indexOf("=");
    if (separatorIndex === -1) continue;

    const key = chunk.slice(0, separatorIndex).trim();
    const value = chunk.slice(separatorIndex + 1).trim();

    if (!key) continue;

    cookies[key] = decodeURIComponent(value);
  }

  return cookies;
};

const createDisplayName = (guestId: string) => {
  const suffix = guestId.replace(/-/g, "").slice(-4).toUpperCase();

  return `Guest-${suffix}`;
};

const isSecureRequest = (request: Request) =>
  new URL(request.url).protocol === "https:";

const buildCookie = (value: string, secure: boolean) =>
  [
    `${cookieName}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${cookieMaxAgeSeconds}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");

const readSignedGuestId = async (request: Request, secret: string) => {
  const raw = parseCookies(request.headers.get("cookie"))[cookieName];

  if (!raw) return null;

  const separatorIndex = raw.lastIndexOf(".");
  if (separatorIndex <= 0) return null;

  const guestId = raw.slice(0, separatorIndex);
  const signature = raw.slice(separatorIndex + 1);

  if (!/^[0-9a-f-]{36}$/i.test(guestId)) return null;

  const expected = await signGuestId(guestId, secret);

  return timingSafeEqual(signature, expected) ? guestId : null;
};

export const resolveGuestSession = async (
  request: Request,
  env: Pick<Env, "DB" | "SESSION_SECRET">,
): Promise<ResolvedSession> => {
  const secret = getSecret(env);
  const now = Date.now();
  const existingGuestId = await readSignedGuestId(request, secret);

  if (existingGuestId) {
    const row = await env.DB.prepare(
      "SELECT id, display_name FROM guest_users WHERE id = ?1",
    )
      .bind(existingGuestId)
      .first<{ id: string; display_name: string }>();

    if (row) {
      await env.DB.prepare(
        "UPDATE guest_users SET last_seen_at = ?1 WHERE id = ?2",
      )
        .bind(now, row.id)
        .run();

      return {
        session: { guestId: row.id, displayName: row.display_name },
        setCookie: null,
      };
    }
  }

  const guestId = crypto.randomUUID();
  const displayName = createDisplayName(guestId);

  await env.DB.prepare(
    "INSERT INTO guest_users (id, display_name, created_at, last_seen_at) VALUES (?1, ?2, ?3, ?3)",
  )
    .bind(guestId, displayName, now)
    .run();

  const signature = await signGuestId(guestId, secret);

  return {
    session: { guestId, displayName },
    setCookie: buildCookie(`${guestId}.${signature}`, isSecureRequest(request)),
  };
};
