export type Env = {
  DB: D1Database;
  CHAT_ROOMS: DurableObjectNamespace;
  APP_NAME?: string;
  SESSION_SECRET: string;
  SECRET_KEY?: string;
  RATE_LIMIT_MAX_REQUESTS?: string;
  RATE_LIMIT_WINDOW_SECONDS?: string;
  RATE_LIMIT_BLOCK_SECONDS?: string;
};
