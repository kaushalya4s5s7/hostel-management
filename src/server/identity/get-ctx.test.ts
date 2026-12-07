import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import type { Ctx, CtxResult } from "./ctx";
import { ctxOrNavigate, ctxOrThrow } from "./get-ctx";

const ctx: Ctx = {
  sessionId: "s1",
  userId: "u1",
  orgId: "11111111-1111-4111-8111-111111111111",
  orgSlug: "sunrise-pg",
  orgName: "Sunrise PG",
  isDemo: false,
  subscriptionStatus: "active",
  subscriptionEndsAt: null,
  subscriptionReadOnlyFrom: null,
  closedAt: null,
  purgeAfter: null,
  membershipId: "22222222-2222-4222-8222-222222222222",
  role: "owner",
  propertyScope: "all",
  memberships: [{ membershipId: "22222222-2222-4222-8222-222222222222", role: "owner" }],
};

/** The digest Next.js puts on its control-flow errors (redirect, notFound). */
function digestOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    const digest = (error as { digest?: string }).digest;
    if (typeof digest === "string") return digest;
    throw error;
  }
  throw new Error("expected Next.js control flow");
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  throw new Error("expected an AppError");
}

describe("getCtx for server actions and route handlers (AC8)", () => {
  it("returns the context when the user is a member", () => {
    expect(ctxOrThrow({ status: "ok", ctx })).toBe(ctx);
  });

  // AC8: no session → UNAUTHENTICATED (401 in routes); unverified users get no further.
  it.each([["unauthenticated"], ["unverified"]] as const)("%s → UNAUTHENTICATED", (status) => {
    expect(codeOf(() => ctxOrThrow({ status }))).toBe("UNAUTHENTICATED");
  });

  // AC8: non-member or unknown organisation → NOT_FOUND (404).
  it("not a member → NOT_FOUND", () => {
    expect(codeOf(() => ctxOrThrow({ status: "not-found" }))).toBe("NOT_FOUND");
  });

  // AC6: an owner or admin without TOTP gets MFA_REQUIRED from every server action and route.
  it("TOTP required but not set up → MFA_REQUIRED", () => {
    expect(codeOf(() => ctxOrThrow({ status: "mfa-required" }))).toBe("MFA_REQUIRED");
  });
});

describe("getCtx for pages (AC8)", () => {
  it("returns the context when the user is a member", () => {
    expect(ctxOrNavigate({ status: "ok", ctx }, "/o/sunrise-pg")).toBe(ctx);
  });

  // AC8: no session → redirect to /sign-in?next=<path>.
  it("redirects a signed-out visit to sign-in with the path as next", () => {
    const digest = digestOf(() =>
      ctxOrNavigate({ status: "unauthenticated" }, "/o/sunrise-pg/staff?page=2"),
    );
    expect(digest).toContain(`;/sign-in?next=${encodeURIComponent("/o/sunrise-pg/staff?page=2")};`);
    expect(digest).toMatch(/^NEXT_REDIRECT;/);
  });

  // AC8: an off-site next value is ignored.
  it("drops a path that isn't same-site", () => {
    for (const path of ["//evil.example/x", "https://evil.example", null]) {
      const digest = digestOf(() => ctxOrNavigate({ status: "unauthenticated" }, path));
      expect(digest).toContain(";/sign-in;");
    }
  });

  // AC3: an unverified user is taken to /verify-email.
  it("sends an unverified user to /verify-email", () => {
    expect(digestOf(() => ctxOrNavigate({ status: "unverified" }, "/o/x"))).toContain(
      ";/verify-email;",
    );
  });

  // AC6: an owner or admin without TOTP is sent to the setup page, and back afterwards.
  it("sends a user who must set up TOTP to the setup page with the path as next", () => {
    const digest = digestOf(() => ctxOrNavigate({ status: "mfa-required" }, "/o/sunrise-pg?x=1"));
    expect(digest).toContain(
      `;/account/security/setup?next=${encodeURIComponent("/o/sunrise-pg?x=1")};`,
    );
    for (const path of ["//evil.example/x", null]) {
      expect(digestOf(() => ctxOrNavigate({ status: "mfa-required" }, path))).toContain(
        ";/account/security/setup;",
      );
    }
  });

  // AC8: non-member → the same 404 as an unknown slug.
  it("renders not found for a non-member", () => {
    const result: CtxResult = { status: "not-found" };
    expect(digestOf(() => ctxOrNavigate(result, "/o/x"))).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
  });
});
