import type { Env } from "../types/env.type";
import { MAX_ATTACHMENT_BYTES } from "../types/protocol.type";
import { createRateLimiter } from "./rate-limiter.service";
import { TeraBoxError } from "./terabox.service";

export const ATTACHMENT_ROOT_DIR = "/amiminn-room";

// Rendered inline in the browser. Everything else is forced to download.
const INLINE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

const mimePattern = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/;

export const getAttachmentMaxBytes = (env: Pick<Env, "ATTACHMENT_MAX_BYTES">) => {
  const parsed = Number(env.ATTACHMENT_MAX_BYTES);

  return Number.isFinite(parsed) && parsed > 0
    ? Math.min(Math.floor(parsed), MAX_ATTACHMENT_BYTES)
    : MAX_ATTACHMENT_BYTES;
};

export const normalizeMimeType = (value: string | undefined) => {
  const mime = (value ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

  return mime.length <= 100 && mimePattern.test(mime)
    ? mime
    : "application/octet-stream";
};

export const isInlineMimeType = (mime: string) => INLINE_MIME_TYPES.has(mime);

export const contentDisposition = (fileName: string, inline: boolean) => {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");

  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
};

// 6 uploads per guest per minute; a 1-minute block after that.
export const uploadLimiter = createRateLimiter({
  limit: 6,
  windowMs: 60_000,
  blockMs: 60_000,
});

/** Maps upstream storage failures to a status/code without leaking upstream details. */
export const describeStorageError = (error: unknown) => {
  if (error instanceof TeraBoxError) {
    if (error.statusCode === 503) {
      return {
        status: 503,
        code: "ATTACHMENTS_DISABLED",
        message: "File attachments are not configured.",
      };
    }

    if (error.statusCode === 404) {
      return {
        status: 404,
        code: "ATTACHMENT_NOT_FOUND",
        message: "Attachment file is no longer available.",
      };
    }

    if (error.statusCode === 507) {
      return {
        status: 507,
        code: "ATTACHMENT_STORAGE_FULL",
        message: "File storage is full.",
      };
    }
  }

  return {
    status: 502,
    code: "ATTACHMENT_STORAGE_ERROR",
    message: "File storage is unavailable. Try again later.",
  };
};
