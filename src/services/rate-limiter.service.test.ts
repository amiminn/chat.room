import { describe, expect, it } from "bun:test";
import {
  createRateLimiter,
  createRateLimiterOptions,
} from "./rate-limiter.service";

describe("rate-limiter.service", () => {
  it("parses environment overrides", () => {
    expect(
      createRateLimiterOptions({
        RATE_LIMIT_MAX_REQUESTS: "25",
        RATE_LIMIT_WINDOW_SECONDS: "2",
        RATE_LIMIT_BLOCK_SECONDS: "30",
      }),
    ).toEqual({ limit: 25, windowMs: 2_000, blockMs: 30_000 });
  });

  it("blocks an IP after the configured burst", () => {
    let now = 1_000;
    const limiter = createRateLimiter({
      limit: 2,
      windowMs: 1_000,
      blockMs: 5_000,
      now: () => now,
    });

    expect(limiter.check("203.0.113.10").blocked).toBe(false);
    expect(limiter.check("203.0.113.10").blocked).toBe(false);
    expect(limiter.check("203.0.113.10")).toEqual({
      blocked: true,
      retryAfterSeconds: 5,
    });

    now += 5_000;

    expect(limiter.check("203.0.113.10").blocked).toBe(false);
  });
});
