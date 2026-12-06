import { describe, expect, it } from "vitest";
import { safeNextPath, signInPath } from "./next-path";

describe("safeNextPath (AC8: only same-site paths are honoured)", () => {
  // AC8
  it("keeps a same-site path with its query and hash", () => {
    expect(safeNextPath("/o/sunrise-pg")).toBe("/o/sunrise-pg");
    expect(safeNextPath("/o/sunrise-pg/staff?page=2#top")).toBe("/o/sunrise-pg/staff?page=2#top");
    expect(safeNextPath("/")).toBe("/");
  });

  // AC8: an off-site next value is ignored.
  it.each([
    "https://evil.example/o/x",
    "//evil.example/o/x",
    "/\\evil.example",
    "\\\\evil.example",
    "/%5Cevil.example",
    "/%2F%2Fevil.example",
    "javascript:alert(1)",
    "o/relative",
    "",
    " /o/x",
    "/o/x\nLocation: https://evil.example",
    "/o/\tx",
    `/${"a".repeat(2048)}`,
  ])("ignores %j", (value) => {
    expect(safeNextPath(value)).toBeNull();
  });

  it("ignores a missing value", () => {
    expect(safeNextPath(null)).toBeNull();
    expect(safeNextPath(undefined)).toBeNull();
  });
});

describe("signInPath", () => {
  // AC8: no session → /sign-in?next=<path>
  it("carries a same-site path as next, encoded", () => {
    const url = new URL(signInPath("/o/sunrise-pg/staff?page=2"), "http://localhost");
    expect(url.pathname).toBe("/sign-in");
    expect(url.searchParams.get("next")).toBe("/o/sunrise-pg/staff?page=2");
  });

  it("drops an unsafe or missing path", () => {
    expect(signInPath("//evil.example")).toBe("/sign-in");
    expect(signInPath(null)).toBe("/sign-in");
  });
});
