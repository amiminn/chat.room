import type { Env } from "../types/env.type";
import type {
  RateLimitEntry,
  RateLimitResult,
  RateLimiterOptions,
} from "../types/rate-limiter.type";

const defaultOptions: RateLimiterOptions = {
  limit: 50,
  windowMs: 1_000,
  blockMs: 5 * 60_000,
};

export const createRateLimiter = (
  options: RateLimiterOptions = defaultOptions,
) => {
  const entries = new Map<string, RateLimitEntry>();
  const now = options.now ?? Date.now;

  return {
    check(ip: string): RateLimitResult {
      const currentTime = now();
      const existing = entries.get(ip);

      if (existing?.blockedUntil && existing.blockedUntil > currentTime) {
        return {
          blocked: true,
          retryAfterSeconds: Math.ceil(
            (existing.blockedUntil - currentTime) / 1_000,
          ),
        };
      }

      if (!existing || existing.windowExpiresAt <= currentTime) {
        entries.set(ip, {
          count: 1,
          windowExpiresAt: currentTime + options.windowMs,
          blockedUntil: 0,
        });

        return { blocked: false, retryAfterSeconds: 0 };
      }

      existing.count += 1;

      if (existing.count > options.limit) {
        existing.blockedUntil = currentTime + options.blockMs;

        return {
          blocked: true,
          retryAfterSeconds: Math.ceil(options.blockMs / 1_000),
        };
      }

      return { blocked: false, retryAfterSeconds: 0 };
    },
    reset() {
      entries.clear();
    },
  };
};

const parsePositiveNumber = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const createRateLimiterOptions = (env?: Partial<Env>): RateLimiterOptions => ({
  limit: parsePositiveNumber(
    env?.RATE_LIMIT_MAX_REQUESTS,
    defaultOptions.limit,
  ),
  windowMs:
    parsePositiveNumber(
      env?.RATE_LIMIT_WINDOW_SECONDS,
      defaultOptions.windowMs / 1_000,
    ) * 1_000,
  blockMs:
    parsePositiveNumber(
      env?.RATE_LIMIT_BLOCK_SECONDS,
      defaultOptions.blockMs / 1_000,
    ) * 1_000,
});

const rateLimiters = new Map<string, ReturnType<typeof createRateLimiter>>();

export const getRateLimiter = (env?: Partial<Env>) => {
  const options = createRateLimiterOptions(env);
  const key = `${options.limit}:${options.windowMs}:${options.blockMs}`;
  const existing = rateLimiters.get(key);

  if (existing) return existing;

  const limiter = createRateLimiter(options);

  rateLimiters.set(key, limiter);

  return limiter;
};

export const getClientIp = (headers: Headers) =>
  headers.get("cf-connecting-ip") ??
  headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
  headers.get("x-real-ip") ??
  "unknown";
