import { Elysia } from "elysia";
import { CloudflareAdapter } from "elysia/adapter/cloudflare-worker";
import { createApiRoutes } from "./routes/api.route";
import { handleWebSocketUpgrade, matchWebSocketPath } from "./routes/ws.route";
import { parseRoomCode } from "./services/room-code.service";
import {
  findRoomByCode,
  getRoomDetailsByCode,
} from "./services/room.service";
import { resolveGuestSession } from "./services/session.service";
import {
  renderHomePage,
  renderInvalidRoomPage,
  renderRoomDetailPage,
  renderRoomNotFoundPage,
} from "./services/ui-html.service";
import { renderRoomPage } from "./services/ui-room.service";
import { apiError } from "./types/response.type";
import type { Env } from "./types/env.type";

export { ChatRoom } from "./durable/chat-room";

const htmlResponse = (markup: string, status = 200) =>
  new Response(markup, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });

const getAppName = (env: Env) => env.APP_NAME || "Amiminn Room";

const withSecurityHeaders = (response: Response) => {
  if (response.status === 101) return response;

  const headers = new Headers(response.headers);
  headers.set(
    "content-security-policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self' ws: wss:; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  headers.set("cross-origin-opener-policy", "same-origin");
  headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  headers.set("x-content-type-options", "nosniff");

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

export const buildApp = (env: Env) =>
  new Elysia({ adapter: CloudflareAdapter, aot: false })
    .use(createApiRoutes(env))
    .get("/", async ({ request, set }) => {
      const { setCookie } = await resolveGuestSession(request, env);

      if (setCookie) set.headers["set-cookie"] = setCookie;

      return htmlResponse(renderHomePage(getAppName(env)));
    })
    .get("/r/:roomCode/info", async ({ params, request, set }) => {
      const appName = getAppName(env);
      const code = parseRoomCode(params.roomCode);
      const { session, setCookie } = await resolveGuestSession(request, env);

      if (setCookie) set.headers["set-cookie"] = setCookie;

      if (!code) {
        return htmlResponse(renderInvalidRoomPage(appName), 400);
      }

      const room = await getRoomDetailsByCode(env.DB, code);

      if (!room) {
        return htmlResponse(renderRoomNotFoundPage(appName, code), 404);
      }

      let onlineCount = 0;

      try {
        const stub = env.CHAT_ROOMS.get(env.CHAT_ROOMS.idFromName(room.id));
        const response = await stub.fetch("https://room.internal/status");

        if (response.ok) {
          const status = await response.json<{ onlineCount?: number }>();
          onlineCount = Math.max(0, Number(status.onlineCount) || 0);
        }
      } catch {
        onlineCount = 0;
      }

      return htmlResponse(
        renderRoomDetailPage({
          appName,
          room,
          roomUrl: `${new URL(request.url).origin}/r/${encodeURIComponent(room.code)}`,
          onlineCount,
          isOwner: room.createdByGuestId === session.guestId,
        }),
      );
    })
    .get("/r/:roomCode", async ({ params, request, set }) => {
      const appName = getAppName(env);
      const code = parseRoomCode(params.roomCode);

      const { setCookie } = await resolveGuestSession(request, env);

      if (setCookie) set.headers["set-cookie"] = setCookie;

      if (!code) {
        return htmlResponse(renderInvalidRoomPage(appName), 400);
      }

      const room = await findRoomByCode(env.DB, code);

      if (!room) {
        return htmlResponse(renderRoomNotFoundPage(appName, code), 404);
      }

      return htmlResponse(
        renderRoomPage({
          appName,
          roomCode: room.code,
          isPrivate: room.private,
        }),
      );
    })
    .onError(({ code, error, set, path }) => {
      if (code === "NOT_FOUND") {
        set.status = 404;

        return apiError("NOT_FOUND", "Route not found.");
      }

      if (
        code === "VALIDATION" ||
        code === "PARSE" ||
        error instanceof SyntaxError
      ) {
        set.status = 400;

        return apiError("BAD_REQUEST", "Request payload is invalid.");
      }

      console.error(
        JSON.stringify({
          event: "request.error",
          path,
          error: error instanceof Error ? error.message : String(error),
        }),
      );

      set.status = 500;

      return apiError("INTERNAL_ERROR", "Something went wrong.");
    });

let app: ReturnType<typeof buildApp> | null = null;

const parseJsonPreflight = async (request: Request) => {
  const contentType = request.headers.get("content-type") || "";

  if (
    request.method !== "POST" ||
    !contentType.includes("application/json")
  ) {
    return null;
  }

  try {
    await request.clone().json();
    return null;
  } catch {
    return apiError("BAD_REQUEST", "Request payload is invalid.");
  }
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const wsRoomCode = matchWebSocketPath(url.pathname);

    if (wsRoomCode !== null) {
      try {
        return withSecurityHeaders(
          await handleWebSocketUpgrade(request, env, wsRoomCode),
        );
      } catch (error) {
        console.error(
          JSON.stringify({
            event: "ws.upgrade_failed",
            error: error instanceof Error ? error.message : String(error),
          }),
        );

        return withSecurityHeaders(
          new Response("WebSocket upgrade failed", { status: 500 }),
        );
      }
    }

    const jsonPreflight = await parseJsonPreflight(request);

    if (jsonPreflight) {
      return withSecurityHeaders(
        new Response(JSON.stringify(jsonPreflight), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
      );
    }

    app ??= buildApp(env);

    return withSecurityHeaders(await app.handle(request));
  },
};
