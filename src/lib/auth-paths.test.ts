import { describe, expect, it } from "vitest";
import { hasSessionCookie, requiresSignIn } from "./auth-paths";
import { safeNextPath, signInPath } from "./next-path";

describe("requiresSignIn", () => {
  it.each([
    ["/account", true],
    ["/account/security", true],
    ["/o/sunrise-pg", true],
    ["/orgs", true],
    ["/portal/home", true],
    ["/", false],
    ["/sign-in", false],
    ["/organisation", false],
    ["/portals", false],
    ["/api/auth/sign-in/email", false],
  ])("%s → %s", (path, expected) => {
    expect(requiresSignIn(path)).toBe(expected);
  });
});

describe("safeNextPath (as the sign-in flow uses it)", () => {
  // Only same-site paths are honoured after sign-in (spec: "only same-site paths").
  it.each([
    ["/account/security", "/account/security"],
    ["/o/sunrise-pg/staff?tab=1", "/o/sunrise-pg/staff?tab=1"],
    [null, null],
    ["", null],
    ["https://evil.example/", null],
    ["//evil.example/x", null],
    ["/\\evil.example", null],
    ["\\\\evil.example", null],
    ["javascript:alert(1)", null],
    ["/%2F%2Fevil.example", null],
    ["/ok\nx", null],
  ])("%j → %j", (next, expected) => {
    expect(safeNextPath(next)).toBe(expected);
  });
});

describe("signInPath", () => {
  it("puts the path and query in next", () => {
    expect(signInPath("/o/a/staff?tab=1")).toBe("/sign-in?next=%2Fo%2Fa%2Fstaff%3Ftab%3D1");
  });
});

describe("hasSessionCookie", () => {
  it("recognises the session cookie with and without the __Secure- prefix", () => {
    expect(hasSessionCookie(["better-auth.session_token"])).toBe(true);
    expect(hasSessionCookie(["__Secure-better-auth.session_token"])).toBe(true);
    expect(hasSessionCookie(["better-auth.session_data", "theme"])).toBe(false);
  });
});
