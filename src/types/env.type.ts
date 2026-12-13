export type Env = {
  DB: D1Database;
  CHAT_ROOMS: DurableObjectNamespace;
  APP_NAME?: string;
  SESSION_SECRET: string;
  SECRET_KEY?: string;
  RATE_LIMIT_MAX_REQUESTS?: string;
  RATE_LIMIT_WINDOW_SECONDS?: string;
  RATE_LIMIT_BLOCK_SECONDS?: string;
  ATTACHMENT_MAX_BYTES?: string;
  TERABOX_NDUS?: string;
  TERABOX_JS_TOKEN?: string;
  TERABOX_APP_ID?: string;
  TERABOX_BROWSER_ID?: string;
  TERABOX_BDSTOKEN?: string;
  TERABOX_BASE_URL?: string;
  TERABOX_UPLOAD_URL?: string;
};
