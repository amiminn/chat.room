import { describe, expect, it } from "bun:test";
import {
  generateRc4Sign,
  joinRemotePath,
  normalizeRemotePath,
  resolveTeraBoxErrno,
  sanitizeFileName,
} from "./terabox.util";

describe("terabox.util", () => {
  it("normalizes remote paths", () => {
    expect(normalizeRemotePath()).toBe("/");
    expect(normalizeRemotePath("a/b/")).toBe("/a/b");
    expect(normalizeRemotePath("\\a\\b")).toBe("/a/b");
    expect(normalizeRemotePath("/a/../../b")).toBe("/b");
    expect(normalizeRemotePath("/..")).toBe("/");
  });

  it("joins directory and file name without traversal", () => {
    expect(joinRemotePath("/", "a.txt")).toBe("/a.txt");
    expect(joinRemotePath("/x/y", "../a.txt")).toBe("/x/y/a.txt");
    expect(() => joinRemotePath("/", "..")).toThrow();
  });

  it("sanitizes file names", () => {
    expect(sanitizeFileName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFileName('a:b*c?"d.png')).toBe("a_b_c__d.png");
    expect(sanitizeFileName("   ")).toBe("file");
    expect(sanitizeFileName(".hidden")).toBe("hidden");
    const long = sanitizeFileName(`${"a".repeat(300)}.pdf`);
    expect(long.length).toBe(120);
    expect(long.endsWith(".pdf")).toBe(true);
  });

  it("matches the reference RC4 signature implementation", () => {
    // Vector computed with the original tera-api generateRc4Sign (Node Buffer base64).
    expect(generateRc4Sign("key", "Plaintext")).toBe("WwBVhEr7HjI8");
  });

  it("classifies errno values", () => {
    expect(resolveTeraBoxErrno(-6).isTokenExpired).toBe(false);
    expect(resolveTeraBoxErrno(4000023).isTokenExpired).toBe(true);
    expect(resolveTeraBoxErrno(-10).statusCode).toBe(507);
    expect(resolveTeraBoxErrno(12345, "boom").message).toContain("boom");
  });
});
