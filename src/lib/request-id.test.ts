import { describe, expect, it } from "vitest";
import { resolveRequestId } from "./request-id";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("resolveRequestId", () => {
  // AC5
  it("keeps a valid incoming id unchanged", () => {
    expect(resolveRequestId("abc-123-XYZ")).toBe("abc-123-XYZ");
    expect(resolveRequestId("a".repeat(64))).toBe("a".repeat(64));
  });

  // AC5
  it.each([
    ["missing", null],
    ["empty", ""],
    ["with a space and punctuation", "bad id!"],
    ["65 characters", "a".repeat(65)],
    ["a control character", "abc\u0007def"],
    ["a newline (log injection)", 'abc\n{"level":"fatal"}'],
    ["non-ASCII", "réquest"],
  ])("replaces an id that is %s with a generated UUID", (_label, incoming) => {
    const id = resolveRequestId(incoming);
    expect(id).toMatch(UUID);
    expect(id).not.toBe(incoming);
  });

  // AC5
  it("generates a different id each time", () => {
    expect(resolveRequestId(null)).not.toBe(resolveRequestId(null));
  });
});
