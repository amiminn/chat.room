import { describe, expect, it } from "bun:test";
import { constantTimeEqual, hasValidSecretKey } from "./secret.service";

describe("secret.service", () => {
  it("compares equal values", () => {
    expect(constantTimeEqual("secret-value", "secret-value")).toBe(true);
    expect(constantTimeEqual("secret-value", "wrong-value!")).toBe(false);
    expect(constantTimeEqual("short", "longer")).toBe(false);
  });

  it("validates x-secret-key values", () => {
    expect(hasValidSecretKey("change-me", "change-me")).toBe(true);
    expect(hasValidSecretKey("wrong", "change-me")).toBe(false);
    expect(hasValidSecretKey(null, "change-me")).toBe(false);
    expect(hasValidSecretKey("change-me", undefined)).toBe(false);
  });
});
