export type RateLimitEntry = {
  count: number;
  windowExpiresAt: number;
  blockedUntil: number;
};

export type RateLimitResult = {
  blocked: boolean;
  retryAfterSeconds: number;
};

export type RateLimiterOptions = {
  limit: number;
  windowMs: number;
  blockMs: number;
  now?: () => number;
};
