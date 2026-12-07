import "server-only";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { mfaSetupPath, REQUEST_PATH_HEADER, signInPath } from "@/lib/next-path";
import { db } from "../db/client";
import { env } from "../env";
import { AppError } from "../errors";
import { requestLogger } from "../logger";
import { auth } from "./auth";
import {
  resolveCtx,
  resolvePortalCtx,
  sessionUser,
  type Ctx,
  type CtxResult,
  type SessionUser,
} from "./ctx";
import { resolvePlatformCtx, type PlatformCtx } from "./platform";
import { userMemberships, type UserMembership } from "./memberships";

/*
 * getCtx() for the three kinds of entry point (doc 04 §4.4 step 2, AC8). React `cache()`
 * memoises per request render, so a layout and its page share one session lookup and one
 * membership query; server actions and route handlers aren't a render pass, so there each call
 * runs once per call (Next.js authentication guide).
 */

const currentSession = cache(async (): Promise<SessionUser | null> =>
  sessionUser(auth(), await headers()),
);

/**
 * The signed-in user of a public page or action (`/invite/[token]`), or null: no redirect.
 * Shares the request's one session lookup with getCtx.
 */
export async function getSessionUser(): Promise<SessionUser | null> {
  return currentSession();
}

const ctxFor = cache(async (orgSlug: string): Promise<CtxResult> =>
  resolveCtx(db(), await currentSession(), orgSlug, { graceDays: env().GRACE_DAYS }),
);

const UNAUTHENTICATED_MESSAGE = "Please sign in to continue.";
const UNVERIFIED_MESSAGE = "Please verify your email to continue.";
const NOT_FOUND_MESSAGE = "We couldn't find that.";
const MFA_REQUIRED_MESSAGE = "Set up two-step sign-in to continue.";

/** For server actions and route handlers: failures become AppErrors (`action()`/`route()`). */
export function ctxOrThrow(result: CtxResult): Ctx {
  switch (result.status) {
    case "ok":
      return result.ctx;
    case "unauthenticated":
      throw new AppError("UNAUTHENTICATED", UNAUTHENTICATED_MESSAGE);
    case "unverified":
      throw new AppError("UNAUTHENTICATED", UNVERIFIED_MESSAGE);
    case "not-found":
      throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    case "mfa-required":
      throw new AppError("MFA_REQUIRED", MFA_REQUIRED_MESSAGE);
  }
}

/**
 * For pages: signed out → `/sign-in?next=<path>` (same-site paths only); unverified →
 * `/verify-email`; not a member → the not-found page, identical to an unknown slug; an owner or
 * admin without TOTP → `/account/security/setup?next=<path>` (AC6).
 */
export function ctxOrNavigate(result: CtxResult, path: string | null): Ctx {
  switch (result.status) {
    case "ok":
      return result.ctx;
    case "unauthenticated":
      redirect(signInPath(path));
    case "unverified":
      redirect("/verify-email");
    case "not-found":
      notFound();
    case "mfa-required":
      redirect(mfaSetupPath(path));
  }
}

/** The context of a server action or route handler under `/o/[orgSlug]`. */
export async function getCtx(orgSlug: string): Promise<Ctx> {
  const result = await ctxFor(orgSlug);
  if (result.status === "mfa-required") await logMfaRequired();
  return ctxOrThrow(result);
}

/** `auth.mfa_required` (spec Observability): who was stopped, never more. */
async function logMfaRequired(): Promise<void> {
  const session = await currentSession();
  (await requestLogger()).info(
    { reason: "auth.mfa_required", userId: session?.userId },
    "two-step sign-in set-up required",
  );
}

/** The context of a page or layout under `/o/[orgSlug]`. */
export async function getPageCtx(orgSlug: string): Promise<Ctx> {
  const result = await ctxFor(orgSlug);
  if (result.status === "ok") return result.ctx;
  if (result.status === "mfa-required") await logMfaRequired();
  return ctxOrNavigate(result, (await headers()).get(REQUEST_PATH_HEADER));
}

const portalCtx = cache(async (): Promise<CtxResult> =>
  resolvePortalCtx(db(), await currentSession(), { graceDays: env().GRACE_DAYS }),
);

/**
 * The context of a resident portal page or layout (`/portal`): the organisation comes from the
 * user's resident membership. Not a resident → the not-found page (AC16). A resident whose
 * access has `ended` (ADR-029) gets the not-found page too, except where `allowEnded` is set:
 * the shell and `/portal`, which show the access-ended page.
 */
export async function getPortalCtx(options: { allowEnded?: boolean } = {}): Promise<Ctx> {
  const result = await portalCtx();
  if (result.status === "ok") {
    if (result.ctx.portalAccess === "ended" && !options.allowEnded) notFound();
    return result.ctx;
  }
  return ctxOrNavigate(result, (await headers()).get(REQUEST_PATH_HEADER));
}

/**
 * Who is signed in, for the user menu of a page that has already called getPageCtx or
 * getPortalCtx (the same cached session: no extra query).
 */
export async function getPageUser(): Promise<{ name: string; email: string }> {
  const session = await currentSession();
  if (!session) redirect(signInPath((await headers()).get(REQUEST_PATH_HEADER)));
  return { name: session.name, email: session.email };
}

/**
 * The signed-in, verified user of a page outside any organisation (`/orgs`, `/portal`), with
 * their active memberships; otherwise the same redirects as getPageCtx.
 */
export const getPageMember = cache(
  async (): Promise<{ session: SessionUser; memberships: UserMembership[] }> => {
    const session = await currentSession();
    if (!session) redirect(signInPath((await headers()).get(REQUEST_PATH_HEADER)));
    if (!session.emailVerified) redirect("/verify-email");
    return { session, memberships: await userMemberships(db(), session.userId) };
  },
);

/* ===== track B: subscriptions-and-support (appended; see docs/plans/PARALLEL.md) ===== */

const platformCtx = cache(async () => resolvePlatformCtx(db(), await currentSession()));

/**
 * The context of a platform server action: failures become AppErrors. A signed-in user without
 * a platform role gets an empty `roles`, so the service answers FORBIDDEN (AC4).
 */
export async function getPlatformCtx(): Promise<PlatformCtx> {
  const result = await platformCtx();
  switch (result.status) {
    case "ok":
      return result.ctx;
    case "unauthenticated":
      throw new AppError("UNAUTHENTICATED", UNAUTHENTICATED_MESSAGE);
    case "unverified":
      throw new AppError("UNAUTHENTICATED", UNVERIFIED_MESSAGE);
    case "mfa-required":
      throw new AppError("MFA_REQUIRED", MFA_REQUIRED_MESSAGE);
  }
}

/**
 * The context of a page under `/platform`: signed out → sign-in, an operator without TOTP → its
 * set-up, anyone without a platform role → the not-found page (indistinguishable from an
 * unknown path).
 */
export async function getPlatformPageCtx(): Promise<PlatformCtx> {
  const result = await platformCtx();
  const path = (await headers()).get(REQUEST_PATH_HEADER);
  switch (result.status) {
    case "ok":
      if (result.ctx.roles.length === 0) notFound();
      return result.ctx;
    case "unauthenticated":
      redirect(signInPath(path));
    case "unverified":
      redirect("/verify-email");
    case "mfa-required":
      redirect(mfaSetupPath(path));
  }
}

// feature 8 (maintenance)
/**
 * The resident portal's context for a server action or route handler (the photo route serves
 * residents too): failures become AppErrors, like `getCtx`.
 */
export async function getPortalRouteCtx(): Promise<Ctx> {
  return ctxOrThrow(await portalCtx());
}
