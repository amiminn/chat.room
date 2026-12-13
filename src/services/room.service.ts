import type { Env } from "../types/env.type";
import type {
  AttachmentPayload,
  ChatMessagePayload,
  RoomInfo,
  RoomSummary,
} from "../types/protocol.type";

type RoomRow = {
  id: string;
  code: string;
  is_private: number;
  created_at: number;
  last_activity_at: number;
};

type RoomDetailsRow = RoomRow & {
  created_by_guest_id: string | null;
  creator_display_name: string | null;
  message_count: number;
  participant_count: number;
};

export type RoomDetails = RoomInfo & {
  createdByGuestId: string | null;
  creatorDisplayName: string | null;
  messageCount: number;
  participantCount: number;
};

const roomColumns = "id, code, is_private, created_at, last_activity_at";

const toRoomInfo = (row: RoomRow): RoomInfo => ({
  id: row.id,
  code: row.code,
  private: row.is_private === 1,
  createdAt: row.created_at,
  lastActivityAt: row.last_activity_at,
});

export const findRoomByCode = async (db: D1Database, code: string) => {
  const row = await db
    .prepare(
      `SELECT ${roomColumns} FROM rooms WHERE code = ?1 AND status = 'active'`,
    )
    .bind(code)
    .first<RoomRow>();

  return row ? toRoomInfo(row) : null;
};

export const getRoomDetailsByCode = async (
  db: D1Database,
  code: string,
): Promise<RoomDetails | null> => {
  const row = await db
    .prepare(
      `SELECT
         r.id,
         r.code,
         r.is_private,
         r.created_at,
         r.last_activity_at,
         r.created_by_guest_id,
         creator.display_name AS creator_display_name,
         r.message_count,
         (
           SELECT COUNT(DISTINCT sender_id)
           FROM messages
           WHERE room_id = r.id AND sender_id IS NOT NULL
         ) AS participant_count
       FROM rooms r
       LEFT JOIN guest_users creator ON creator.id = r.created_by_guest_id
       WHERE r.code = ?1 AND r.status = 'active'`,
    )
    .bind(code)
    .first<RoomDetailsRow>();

  if (!row) return null;

  return {
    ...toRoomInfo(row),
    createdByGuestId: row.created_by_guest_id,
    creatorDisplayName: row.creator_display_name,
    messageCount: row.message_count,
    participantCount: row.participant_count,
  };
};

export const closeRoomOwnedByGuest = async (
  db: D1Database,
  roomId: string,
  guestId: string,
) => {
  const result = await db
    .prepare(
      `UPDATE rooms
       SET status = 'closed'
       WHERE id = ?1 AND created_by_guest_id = ?2 AND status = 'active'`,
    )
    .bind(roomId, guestId)
    .run();

  return result.meta.changes > 0;
};

export const reopenRoomOwnedByGuest = async (
  db: D1Database,
  roomId: string,
  guestId: string,
) => {
  await db
    .prepare(
      `UPDATE rooms
       SET status = 'active'
       WHERE id = ?1 AND created_by_guest_id = ?2 AND status = 'closed'`,
    )
    .bind(roomId, guestId)
    .run();
};

export const deleteClosedRoomOwnedByGuest = async (
  db: D1Database,
  roomId: string,
  guestId: string,
) => {
  const results = await db.batch([
    db.prepare("DELETE FROM attachments WHERE room_id = ?1").bind(roomId),
    db.prepare("DELETE FROM messages WHERE room_id = ?1").bind(roomId),
    db
      .prepare(
        `DELETE FROM rooms
         WHERE id = ?1 AND created_by_guest_id = ?2 AND status = 'closed'`,
      )
      .bind(roomId, guestId),
  ]);

  return (results[2]?.meta.changes ?? 0) > 0;
};

export const resolveRoom = async (
  db: D1Database,
  code: string,
  wantsPrivate: boolean,
  createdByGuestId: string,
): Promise<{ room: RoomInfo; created: boolean }> => {
  const existing = await findRoomByCode(db, code);

  if (existing) return { room: existing, created: false };

  const now = Date.now();
  const id = crypto.randomUUID();

  const insert = await db
    .prepare(
      `INSERT INTO rooms (id, code, is_private, created_by_guest_id, created_at, last_activity_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)
       ON CONFLICT (code) DO NOTHING`,
    )
    .bind(id, code, wantsPrivate ? 1 : 0, createdByGuestId, now)
    .run();

  if (insert.meta.changes > 0) {
    return {
      room: {
        id,
        code,
        private: wantsPrivate,
        createdAt: now,
        lastActivityAt: now,
      },
      created: true,
    };
  }

  const raced = await findRoomByCode(db, code);

  if (!raced) throw new Error("Room creation failed");

  return { room: raced, created: false };
};

export const listPublicRooms = async (
  db: D1Database,
  limit = 50,
): Promise<RoomSummary[]> => {
  const result = await db
    .prepare(
      `SELECT code, last_activity_at
       FROM rooms
       WHERE is_private = 0 AND status = 'active'
       ORDER BY last_activity_at DESC
       LIMIT ?1`,
    )
    .bind(limit)
    .all<{ code: string; last_activity_at: number }>();

  return (result.results ?? []).map((row) => ({
    code: row.code,
    lastActivityAt: row.last_activity_at,
  }));
};

export type MessageRow = {
  id: string;
  sender_id: string | null;
  sender_name: string;
  body: string;
  created_at: number;
  attachment_id: string | null;
  attachment_name: string | null;
  attachment_mime: string | null;
  attachment_size: number | null;
};

export const attachmentUrl = (id: string) =>
  `/api/attachments/${encodeURIComponent(id)}`;

const messageSelect = `SELECT m.id, m.sender_id, m.sender_name, m.body, m.created_at,
                  a.id AS attachment_id, a.file_name AS attachment_name,
                  a.mime_type AS attachment_mime, a.size_bytes AS attachment_size
           FROM messages m
           LEFT JOIN attachments a ON a.message_id = m.id`;

export const listRoomMessages = async (
  db: D1Database,
  roomId: string,
  limit: number,
  before?: { createdAt: number; id: string },
) => {
  const queryLimit = Math.min(Math.max(limit, 1), 100) + 1;
  const statement = before
    ? db
        .prepare(
          `${messageSelect}
           WHERE m.room_id = ?1
             AND (m.created_at < ?2 OR (m.created_at = ?2 AND m.id < ?3))
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT ?4`,
        )
        .bind(roomId, before.createdAt, before.id, queryLimit)
    : db
        .prepare(
          `${messageSelect}
           WHERE m.room_id = ?1
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT ?2`,
        )
        .bind(roomId, queryLimit);

  const result = await statement.all<MessageRow>();
  const rows = result.results ?? [];
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  pageRows.reverse();

  const messages: ChatMessagePayload[] = pageRows.map((row) => ({
    id: row.id,
    roomId,
    sender: { id: row.sender_id, displayName: row.sender_name },
    message: row.body,
    createdAt: row.created_at,
    ...(row.attachment_id
      ? {
          attachment: {
            id: row.attachment_id,
            name: row.attachment_name ?? "file",
            mimeType: row.attachment_mime ?? "application/octet-stream",
            size: row.attachment_size ?? 0,
            url: attachmentUrl(row.attachment_id),
          } satisfies AttachmentPayload,
        }
      : {}),
  }));

  const oldest = messages[0];

  return {
    messages,
    hasMore,
    nextCursor: hasMore && oldest
      ? { beforeCreatedAt: oldest.createdAt, beforeId: oldest.id }
      : null,
  };
};

export type AttachmentInput = {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  remotePath: string;
  remoteFsId: string;
};

export type AttachmentRecord = {
  id: string;
  roomId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  remotePath: string;
  remoteFsId: string;
};

export const persistMessage = async (
  db: D1Database,
  input: {
    id: string;
    roomId: string;
    senderId: string;
    senderName: string;
    body: string;
    createdAt: number;
    attachment?: AttachmentInput;
  },
) => {
  const attachmentStatements = input.attachment
    ? [
        db
          .prepare(
            `INSERT INTO attachments
               (id, room_id, message_id, uploader_id, file_name, mime_type,
                size_bytes, remote_path, remote_fs_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
          )
          .bind(
            input.attachment.id,
            input.roomId,
            input.id,
            input.senderId,
            input.attachment.fileName,
            input.attachment.mimeType,
            input.attachment.sizeBytes,
            input.attachment.remotePath,
            input.attachment.remoteFsId,
            input.createdAt,
          ),
      ]
    : [];

  await db.batch([
    db
      .prepare(
        `INSERT INTO messages (id, room_id, sender_id, sender_name, body, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      )
      .bind(
        input.id,
        input.roomId,
        input.senderId,
        input.senderName,
        input.body,
        input.createdAt,
      ),
    db
      .prepare(
        `UPDATE rooms
         SET last_activity_at = ?1, message_count = message_count + 1
         WHERE id = ?2`,
      )
      .bind(input.createdAt, input.roomId),
    ...attachmentStatements,
  ]);
};

export const findAttachment = async (
  db: D1Database,
  id: string,
): Promise<(AttachmentRecord & { roomCode: string }) | null> => {
  const row = await db
    .prepare(
      `SELECT a.id, a.room_id, a.file_name, a.mime_type, a.size_bytes,
              a.remote_path, a.remote_fs_id, r.code AS room_code
       FROM attachments a
       JOIN rooms r ON r.id = a.room_id
       WHERE a.id = ?1 AND r.status = 'active'`,
    )
    .bind(id)
    .first<{
      id: string;
      room_id: string;
      file_name: string;
      mime_type: string;
      size_bytes: number;
      remote_path: string;
      remote_fs_id: string;
      room_code: string;
    }>();

  return row
    ? {
        id: row.id,
        roomId: row.room_id,
        roomCode: row.room_code,
        fileName: row.file_name,
        mimeType: row.mime_type,
        sizeBytes: row.size_bytes,
        remotePath: row.remote_path,
        remoteFsId: row.remote_fs_id,
      }
    : null;
};

export const listRoomAttachmentPaths = async (db: D1Database, roomId: string) => {
  const result = await db
    .prepare("SELECT remote_path FROM attachments WHERE room_id = ?1")
    .bind(roomId)
    .all<{ remote_path: string }>();

  return (result.results ?? []).map((row) => row.remote_path);
};

export const assertDatabase = (db: D1Database | undefined) => {
  if (!db) throw new Error("D1 binding DB is not configured");

  return db;
};
