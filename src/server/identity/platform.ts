import "server-only";
import { eq } from "drizzle-orm";
import type { PlatformRole } from "@/lib/roles";
import type { Database } from "../db/client";
import { platformRoles } from "../db/schema";
import { AppError } from "../errors";
import { platformAllows, type PlatformPermission } from "./permissions";
import type { SessionUser } from "./ctx";

/**
 * The context of a platform operator (doc 03 §3.5, F17): a verified user with TOTP and zero or
 * more platform roles, outside any organisation. `roles` may be empty: a page then answers 404
 * (`getPlatformPageCtx`), while an action's service answers FORBIDDEN (`authorizePlatform`).
 */
export interface PlatformCtx {
  userId: string;
  sessionId: string;
  name: string;
  email: string;
  roles: readonly PlatformRole[];
}

export type PlatformCtxResult =
  | { status: "ok"; ctx: PlatformCtx }
  | { status: "unauthenticated" }
  | { status: "unverified" }
  | { status: "mfa-required" };

export async function resolvePlatformCtx(
  database: Database,
  session: SessionUser | null,
): Promise<PlatformCtxResult> {
  if (!session) return { status: "unauthenticated" };
  if (!session.emailVerified) return { status: "unverified" };
  const rows = await database
    .select({ role: platformRoles.role })
    .from(platformRoles)
    .where(eq(platformRoles.userId, session.userId));
  // A platform role makes TOTP mandatory (ADR-004): no operator acts without it.
  if (rows.length > 0 && !session.twoFactorEnabled) return { status: "mfa-required" };
  return {
    status: "ok",
    ctx: {
      userId: session.userId,
      sessionId: session.sessionId,
      name: session.name,
      email: session.email,
      roles: rows.map((row) => row.role),
    },
  };
}

/** Refuses with FORBIDDEN unless one of the operator's platform roles holds the permission. */
export function authorizePlatform(ctx: PlatformCtx, permission: PlatformPermission): void {
  if (!platformAllows(ctx.roles, permission)) {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
}

/** The role recorded as the actor's role in the audit log: the strongest one held. */
export function platformActorRole(ctx: PlatformCtx): PlatformRole {
  return ctx.roles.includes("platform_admin") ? "platform_admin" : "support_operator";
}
