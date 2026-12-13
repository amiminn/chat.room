import { Elysia, t } from "elysia";
import {
  ATTACHMENT_ROOT_DIR,
  contentDisposition,
  describeStorageError,
  getAttachmentMaxBytes,
  isInlineMimeType,
  normalizeMimeType,
  uploadLimiter,
} from "../services/attachment.service";
import {
  TeraBoxClient,
  isTeraBoxConfigured,
} from "../services/terabox.service";
import { sanitizeFileName } from "../services/terabox.util";
import { MAX_MESSAGE_LENGTH } from "../types/protocol.type";
import { getClientIp, getRateLimiter } from "../services/rate-limiter.service";
import { hasValidSecretKey } from "../services/secret.service";
import type { Env } from "../types/env.type";
import { apiError, apiSuccess } from "../types/response.type";
import { parseRoomCode } from "../services/room-code.service";
import { resolveGuestSession } from "../services/session.service";
import {
  assertDatabase,
  closeRoomOwnedByGuest,
  attachmentUrl,
  deleteClosedRoomOwnedByGuest,
  findAttachment,
  findRoomByCode,
  getRoomDetailsByCode,
  listPublicRooms,
  listRoomAttachmentPaths,
  listRoomMessages,
  persistMessage,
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

        const remotePaths = await listRoomAttachmentPaths(db, room.id);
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

        if (remotePaths.length > 0 && isTeraBoxConfigured(env)) {
          try {
            await new TeraBoxClient(env).deleteItems(remotePaths);
          } catch (error) {
            // Room is already gone; leftover files are an ops concern, not a user error.
            console.error(
              JSON.stringify({
                event: "attachments.cleanup_failed",
                roomId: room.id,
                count: remotePaths.length,
                error: error instanceof Error ? error.message : String(error),
              }),
            );
          }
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
    )
    .post(
      "/rooms/:roomCode/attachments",
      async ({ params, body, request, set }) => {
        const code = parseRoomCode(params.roomCode);

        if (!code) {
          set.status = 400;

          return apiError("INVALID_ROOM_CODE", "Invalid room code.");
        }

        if (!isTeraBoxConfigured(env)) {
          set.status = 503;

          return apiError(
            "ATTACHMENTS_DISABLED",
            "File attachments are not configured.",
          );
        }

        const db = assertDatabase(env.DB);
        const room = await findRoomByCode(db, code);

        if (!room) {
          set.status = 404;

          return apiError("ROOM_NOT_FOUND", "Room not found.");
        }

        const { session, setCookie } = await resolveGuestSession(request, {
          DB: db,
          SESSION_SECRET: env.SESSION_SECRET,
        });

        if (setCookie) set.headers["set-cookie"] = setCookie;

        const limit = uploadLimiter.check(session.guestId);

        if (limit.blocked) {
          set.status = 429;
          set.headers["retry-after"] = String(limit.retryAfterSeconds);

          return apiError("RATE_LIMITED", "You are uploading too fast.");
        }

        const { file } = body;
        const maxBytes = getAttachmentMaxBytes(env);
        const caption = (body.caption ?? "").trim();

        if (file.size <= 0) {
          set.status = 400;

          return apiError("EMPTY_FILE", "File is empty.");
        }

        if (file.size > maxBytes) {
          set.status = 413;

          return apiError(
            "FILE_TOO_LARGE",
            `File is too large (max ${Math.floor(maxBytes / (1024 * 1024))} MB).`,
          );
        }

        if (caption.length > MAX_MESSAGE_LENGTH) {
          set.status = 400;

          return apiError("MESSAGE_TOO_LONG", "Caption is too long.");
        }

        const attachmentId = crypto.randomUUID();
        const messageId = crypto.randomUUID();
        const fileName = sanitizeFileName(file.name);
        const mimeType = normalizeMimeType(file.type);
        const client = new TeraBoxClient(env);
        let remote: Awaited<ReturnType<TeraBoxClient["uploadFile"]>>;

        try {
          remote = await client.uploadFile({
            file,
            directory: `${ATTACHMENT_ROOT_DIR}/${room.code}`,
            fileName: `${attachmentId}_${fileName}`,
          });
        } catch (error) {
          const failure = describeStorageError(error);

          console.error(
            JSON.stringify({
              event: "attachment.upload_failed",
              roomId: room.id,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
          set.status = failure.status;

          return apiError(failure.code, failure.message);
        }

        const createdAt = Date.now();

        try {
          await persistMessage(db, {
            id: messageId,
            roomId: room.id,
            senderId: session.guestId,
            senderName: session.displayName,
            body: caption || fileName,
            createdAt,
            attachment: {
              id: attachmentId,
              fileName,
              mimeType,
              sizeBytes: file.size,
              remotePath: remote.path,
              remoteFsId: remote.fsId,
            },
          });
        } catch (error) {
          await client.deleteItems([remote.path]).catch(() => undefined);
          throw error;
        }

        const message = {
          id: messageId,
          roomId: room.id,
          sender: { id: session.guestId, displayName: session.displayName },
          message: caption || fileName,
          createdAt,
          attachment: {
            id: attachmentId,
            name: fileName,
            mimeType,
            size: file.size,
            url: attachmentUrl(attachmentId),
          },
        };

        try {
          const stub = env.CHAT_ROOMS.get(env.CHAT_ROOMS.idFromName(room.id));

          await stub.fetch("https://room.internal/message", {
            method: "POST",
            body: JSON.stringify(message),
          });
        } catch (error) {
          // Message is saved; clients will pick it up from history.
          console.error(
            JSON.stringify({
              event: "attachment.broadcast_failed",
              roomId: room.id,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        }

        set.status = 201;

        return apiSuccess({ message });
      },
      {
        beforeHandle: ({ request, set }) => {
          // Cheap guard before the multipart body is buffered in memory (+1 MB form overhead).
          const length = Number(request.headers.get("content-length"));

          if (
            Number.isFinite(length) &&
            length > getAttachmentMaxBytes(env) + 1024 * 1024
          ) {
            set.status = 413;

            return apiError("FILE_TOO_LARGE", "File is too large.");
          }
        },
        params: t.Object({ roomCode: t.String() }),
        body: t.Object({
          file: t.File(),
          caption: t.Optional(t.String()),
        }),
      },
    )
    .get(
      "/attachments/:attachmentId",
      async ({ params, request, set }) => {
        if (!/^[0-9a-f-]{36}$/i.test(params.attachmentId)) {
          set.status = 404;

          return apiError("ATTACHMENT_NOT_FOUND", "Attachment not found.");
        }

        if (!isTeraBoxConfigured(env)) {
          set.status = 503;

          return apiError(
            "ATTACHMENTS_DISABLED",
            "File attachments are not configured.",
          );
        }

        const attachment = await findAttachment(
          assertDatabase(env.DB),
          params.attachmentId,
        );

        if (!attachment) {
          set.status = 404;

          return apiError("ATTACHMENT_NOT_FOUND", "Attachment not found.");
        }

        let upstream: Response;

        try {
          upstream = await new TeraBoxClient(env).download(
            attachment.remoteFsId,
            request.headers.get("range"),
          );
        } catch (error) {
          const failure = describeStorageError(error);

          console.error(
            JSON.stringify({
              event: "attachment.download_failed",
              attachmentId: attachment.id,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
          set.status = failure.status;

          return apiError(failure.code, failure.message);
        }

        const inline = isInlineMimeType(attachment.mimeType);
        const headers = new Headers({
          "content-type": inline
            ? attachment.mimeType
            : "application/octet-stream",
          "content-disposition": contentDisposition(attachment.fileName, inline),
          "accept-ranges": "bytes",
          "cache-control": "private, max-age=86400",
        });

        for (const name of ["content-length", "content-range"]) {
          const value = upstream.headers.get(name);

          if (value) headers.set(name, value);
        }

        return new Response(upstream.body, {
          status: upstream.status,
          headers,
        });
      },
      { params: t.Object({ attachmentId: t.String() }) },
    );
