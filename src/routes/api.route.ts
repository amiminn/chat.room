import { Elysia, t } from "elysia";
import { getClientIp, getRateLimiter } from "../services/rate-limiter.service";
import { hasValidSecretKey } from "../services/secret.service";
import type { Env } from "../types/env.type";
import { apiError, apiSuccess } from "../types/response.type";
import { parseRoomCode } from "../services/room-code.service";
import { resolveGuestSession } from "../services/session.service";
import {
  assertDatabase,
  closeRoomOwnedByGuest,
  deleteClosedRoomOwnedByGuest,
  findRoomByCode,
  getRoomDetailsByCode,
  listPublicRooms,
  listRoomMessages,
  reopenRoomOwnedByGuest,
  resolveRoom,
} from "../services/room.service";

const DEFAULT_HISTORY_LIMIT = 50;
const MAX_HISTORY_LIMIT = 100;

const parseLimit = (value: string | undefined) => {
  const parsed = Number(value);

  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_HISTORY_LIMIT;

  return Math.min(Math.floor(parsed), MAX_HISTORY_LIMIT);
};

export const createApiRoutes = (env: Env) =>
  new Elysia({ prefix: "/api" })
    .onBeforeHandle(({ request, set }) => {
      const result = getRateLimiter(env).check(getClientIp(request.headers));

      if (!result.blocked) return;

      set.status = 429;
      set.headers["retry-after"] = String(result.retryAfterSeconds);

      return apiError(
        "RATE_LIMITED",
        "Too many requests. Please try again later.",
      );
    })
    .get("/health", () => apiSuccess({ status: "ok" }))
    .get("/internal/health", ({ request, set }) => {
      if (!env.SECRET_KEY?.trim()) {
        set.status = 500;

        return apiError(
          "SECRET_KEY_MISSING",
          "SECRET_KEY is not configured.",
        );
      }

      if (
        !hasValidSecretKey(
          request.headers.get("x-secret-key"),
          env.SECRET_KEY,
        )
      ) {
        set.status = 401;

        return apiError("UNAUTHORIZED", "Invalid secret key.");
      }

      return apiSuccess({ status: "ok", protected: true });
    })
    .get("/session", async ({ request, set }) => {
      const db = assertDatabase(env.DB);
      const { session, setCookie } = await resolveGuestSession(request, {
        DB: db,
        SESSION_SECRET: env.SESSION_SECRET,
      });

      if (setCookie) set.headers["set-cookie"] = setCookie;

      return apiSuccess({
        guestId: session.guestId,
        displayName: session.displayName,
      });
    })
    .get("/rooms/public", async () => {
      const rooms = await listPublicRooms(assertDatabase(env.DB));

      return apiSuccess({ rooms });
    })
    .post(
      "/rooms/resolve",
      async ({ request, body, set }) => {
        const code = parseRoomCode(body.code);

        if (!code) {
          set.status = 400;

          return apiError(
            "INVALID_ROOM_CODE",
            "Room code must be 3-64 characters: a-z, 0-9, - or _.",
          );
        }

        const db = assertDatabase(env.DB);
        const { session, setCookie } = await resolveGuestSession(request, {
          DB: db,
          SESSION_SECRET: env.SESSION_SECRET,
        });

        if (setCookie) set.headers["set-cookie"] = setCookie;

        const { room, created } = await resolveRoom(
          db,
          code,
          body.private === true,
          session.guestId,
        );

        console.log(
          JSON.stringify({
            event: created ? "room.created" : "room.joined",
            roomId: room.id,
            code: room.code,
          }),
        );

        return apiSuccess({
          room: {
            code: room.code,
            private: room.private,
          },
          created,
        });
      },
      {
        body: t.Object({
          code: t.String(),
          private: t.Optional(t.Boolean()),
        }),
      },
    )
    .get(
      "/rooms/:roomCode",
      async ({ params, request, set }) => {
        const code = parseRoomCode(params.roomCode);

        if (!code) {
          set.status = 400;

          return apiError("INVALID_ROOM_CODE", "Invalid room code.");
        }

        const db = assertDatabase(env.DB);
        const room = await getRoomDetailsByCode(db, code);

        if (!room) {
          set.status = 404;

          return apiError("ROOM_NOT_FOUND", "Room not found.");
        }

        const { session, setCookie } = await resolveGuestSession(request, {
          DB: db,
          SESSION_SECRET: env.SESSION_SECRET,
        });

        if (setCookie) set.headers["set-cookie"] = setCookie;

        return apiSuccess({
          room: {
            code: room.code,
            private: room.private,
            createdAt: room.createdAt,
            lastActivityAt: room.lastActivityAt,
            messageCount: room.messageCount,
            participantCount: room.participantCount,
            creatorDisplayName: room.creatorDisplayName,
            owner: room.createdByGuestId === session.guestId,
          },
        });
      },
      { params: t.Object({ roomCode: t.String() }) },
    )
    .delete(
      "/rooms/:roomCode",
      async ({ params, request, set }) => {
        const code = parseRoomCode(params.roomCode);

        if (!code) {
          set.status = 400;

          return apiError("INVALID_ROOM_CODE", "Invalid room code.");
        }

        const db = assertDatabase(env.DB);
        const { session, setCookie } = await resolveGuestSession(request, {
          DB: db,
          SESSION_SECRET: env.SESSION_SECRET,
        });

        if (setCookie) set.headers["set-cookie"] = setCookie;

        const room = await getRoomDetailsByCode(db, code);

        if (!room) {
          set.status = 404;

          return apiError("ROOM_NOT_FOUND", "Room not found.");
        }

        if (room.createdByGuestId !== session.guestId) {
          set.status = 403;

          return apiError(
            "ROOM_OWNER_REQUIRED",
            "Only the guest who created this room can delete it.",
          );
        }

        const closed = await closeRoomOwnedByGuest(
          db,
          room.id,
          session.guestId,
        );

        if (!closed) {
          set.status = 409;

          return apiError(
            "ROOM_DELETE_CONFLICT",
            "Room could not be deleted. Refresh and try again.",
          );
        }

        try {
          const stub = env.CHAT_ROOMS.get(env.CHAT_ROOMS.idFromName(room.id));
          const cleanupResponse = await stub.fetch("https://room.internal/room", {
            method: "DELETE",
          });

          if (!cleanupResponse.ok) {
            throw new Error("Room realtime cleanup failed");
          }

          const deleted = await deleteClosedRoomOwnedByGuest(
            db,
            room.id,
            session.guestId,
          );

          if (!deleted) {
            throw new Error("Room database cleanup failed");
          }
        } catch (error) {
          await reopenRoomOwnedByGuest(db, room.id, session.guestId);
          throw error;
        }

        console.log(
          JSON.stringify({
            event: "room.deleted",
            roomId: room.id,
            code: room.code,
            deletedByGuestId: session.guestId,
          }),
        );

        return apiSuccess({ deleted: true, code: room.code });
      },
      { params: t.Object({ roomCode: t.String() }) },
    )
    .get(
      "/rooms/:roomCode/messages",
      async ({ params, query, set }) => {
        const code = parseRoomCode(params.roomCode);

        if (!code) {
          set.status = 400;

          return apiError("INVALID_ROOM_CODE", "Invalid room code.");
        }

        const db = assertDatabase(env.DB);
        const room = await findRoomByCode(db, code);

        if (!room) {
          set.status = 404;

          return apiError("ROOM_NOT_FOUND", "Room not found.");
        }

        const limit = parseLimit(query.limit);
        const beforeCreatedAt = Number(query.beforeCreatedAt);
        const beforeId =
          typeof query.beforeId === "string" && query.beforeId.length > 0
            ? query.beforeId
            : null;
        const hasCursorInput =
          query.beforeCreatedAt !== undefined || query.beforeId !== undefined;

        if (
          hasCursorInput &&
          (!Number.isFinite(beforeCreatedAt) || beforeCreatedAt <= 0 || !beforeId)
        ) {
          set.status = 400;

          return apiError(
            "INVALID_CURSOR",
            "Both beforeCreatedAt and beforeId are required.",
          );
        }

        const before =
          Number.isFinite(beforeCreatedAt) && beforeCreatedAt > 0 && beforeId
            ? { createdAt: beforeCreatedAt, id: beforeId }
            : undefined;

        const page = await listRoomMessages(db, room.id, limit, before);

        return apiSuccess({
          messages: page.messages,
          limit,
          hasMore: page.hasMore,
          nextCursor: page.nextCursor,
        });
      },
      {
        params: t.Object({ roomCode: t.String() }),
        query: t.Object({
          limit: t.Optional(t.String()),
          beforeCreatedAt: t.Optional(t.String()),
          beforeId: t.Optional(t.String()),
        }),
      },
    );
