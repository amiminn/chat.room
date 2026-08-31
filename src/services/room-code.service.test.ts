import { describe, expect, it } from "bun:test";
import {
  isValidRoomCode,
  normalizeRoomCode,
  parseRoomCode,
} from "./room-code.service";

describe("room-code.service", () => {
  it("normalizes spaces and case", () => {
    expect(normalizeRoomCode("  GeneRal  ")).toBe("general");
  });

  it("accepts valid room codes", () => {
    expect(isValidRoomCode("general")).toBe(true);
    expect(isValidRoomCode("room-123")).toBe(true);
    expect(isValidRoomCode("project_xyz")).toBe(true);
  });

  it("rejects invalid room codes", () => {
    expect(isValidRoomCode("ab")).toBe(false);
    expect(isValidRoomCode("room test")).toBe(false);
    expect(isValidRoomCode("../../admin")).toBe(false);
    expect(isValidRoomCode("<script>")).toBe(false);
  });

  it("parses only valid normalized room codes", () => {
    expect(parseRoomCode("  Project_XYZ  ")).toBe("project_xyz");
    expect(parseRoomCode("room test")).toBeNull();
    expect(parseRoomCode(null)).toBeNull();
  });
});
