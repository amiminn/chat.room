import type { Env } from "../types/env.type";
import { parseRoomCode } from "../services/room-code.service";
import { resolveGuestSession } from "../services/session.service";
import { findRoomByCode } from "../services/room.service";

const wsPathPattern = /^\/ws\/rooms\/([^/]+)$/;

export const matchWebSocketPath = (pathname: string) => {
  const match = wsPathPattern.exec(pathname);

  if (!match) return null;

  try {
    return decodeURIComponent(match[1]);
  } catch {
    return "";
  }
};

const isAllowedOrigin = (request: Request) => {
  const origin = request.headers.get("Origin");

  if (!origin) return false;

  const requestUrl = new URL(request.url);

  try {
    const originUrl = new URL(origin);

    if (originUrl.host === requestUrl.host) {
      if (requestUrl.hostname === "room.amiminn.com") {
        return originUrl.protocol === "https:";
      }

      return originUrl.protocol === requestUrl.protocol;
    }

    const localHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

    return (
      localHosts.has(originUrl.hostname) &&
      localHosts.has(requestUrl.hostname)
    );
  } catch {
    return false;
  }
};

export const handleWebSocketUpgrade = async (
  request: Request,
  env: Env,
  rawRoomCode: string,
): Promise<Response> => {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Expected WebSocket upgrade", { status: 426 });
  }

  if (!isAllowedOrigin(request)) {
    return new Response("Origin not allowed", { status: 403 });
  }

  const code = parseRoomCode(rawRoomCode);

  if (!code) {
    return new Response("Invalid room code", { status: 400 });
  }

  const room = await findRoomByCode(env.DB, code);

  if (!room) {
    return new Response("Room not found", { status: 404 });
  }

  const { session, setCookie } = await resolveGuestSession(request, env);

  const stub = env.CHAT_ROOMS.get(env.CHAT_ROOMS.idFromName(room.id));

  const headers = new Headers(request.headers);

  for (const name of [
    "X-Room-Guest-Id",
    "X-Room-Guest-Name",
    "X-Room-Id",
    "X-Room-Code",
    "X-Room-Private",
  ]) {
    headers.delete(name);
  }

  headers.set("X-Room-Guest-Id", session.guestId);
  headers.set("X-Room-Guest-Name", session.displayName);
  headers.set("X-Room-Id", room.id);
  headers.set("X-Room-Code", room.code);
  headers.set("X-Room-Private", room.private ? "1" : "0");

  const response = await stub.fetch(
    new Request(request.url, {
      method: request.method,
      headers,
    }),
  );

  if (!setCookie) {
    return response;
  }

  const responseHeaders = new Headers(response.headers);
  responseHeaders.set("set-cookie", setCookie);

  return new Response(null, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
    webSocket: response.webSocket,
  });
};
