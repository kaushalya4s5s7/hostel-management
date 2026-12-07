import "server-only";
import { eq } from "drizzle-orm";
import { PLATFORM_ROLES, type PlatformRole } from "@/lib/roles";
import type { Database } from "../db/client";
import { platformRoles, user } from "../db/schema";
import { normalizeEmail } from "./email";
import { isDemoAccount } from "./demo";
import { capPrivilegedSessions } from "./privileged";

/**
 * `pnpm platform:grant <email> <role>` (ADR-021, spec "Platform admin", AC19): gives an
 * existing, verified account a platform role. Idempotent: granting a role the account already
 * holds changes nothing. The console that uses these roles comes in feature 13.
 *
 * A platform role makes TOTP mandatory (getCtx sends the user to set it up) and caps the
 * user's sessions at PRIVILEGED_SESSION_HOURS, existing sessions included, like a promotion to
 * owner (privileged.ts). Demo accounts are refused: anyone can open one with a click, with no
 * second factor.
 *
 * Platform roles belong to no organisation, so there is no tenant audit row to write; the
 * script's log line (`platform.role_granted`, user id only) is the record.
 */

export type PlatformGrantFailure = "UNKNOWN_EMAIL" | "NOT_VERIFIED" | "DEMO_ACCOUNT" | "BAD_ROLE";

export class PlatformGrantError extends Error {
  override name = "PlatformGrantError";
  readonly reason: PlatformGrantFailure;
  constructor(reason: PlatformGrantFailure, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface PlatformGrantResult {
  userId: string;
  role: PlatformRole;
  /** False when the account already held the role (nothing changed). */
  granted: boolean;
}

export function isPlatformRole(value: string): value is PlatformRole {
  return (PLATFORM_ROLES as readonly string[]).includes(value);
}

export async function grantPlatformRole(
  database: Database,
  rawEmail: string,
  role: string,
  privilegedSessionHours: number,
): Promise<PlatformGrantResult> {
  if (!isPlatformRole(role)) {
    throw new PlatformGrantError(
      "BAD_ROLE",
      `Unknown platform role "${role}". Use one of: ${PLATFORM_ROLES.join(", ")}.`,
    );
  }
  const email = normalizeEmail(rawEmail);
  const [account] = await database
    .select({ id: user.id, verified: user.emailVerified })
    .from(user)
    .where(eq(user.email, email))
    .limit(1);
  if (!account) {
    throw new PlatformGrantError("UNKNOWN_EMAIL", "No account has that email; nothing changed.");
  }
  if (!account.verified) {
    throw new PlatformGrantError(
      "NOT_VERIFIED",
      "That account hasn't verified its email yet; nothing changed.",
    );
  }
  if (await isDemoAccount(database, account.id)) {
    throw new PlatformGrantError(
      "DEMO_ACCOUNT",
      "That is a shared demo account; it can't hold a platform role. Nothing changed.",
    );
  }

  return database.transaction(async (tx) => {
    const inserted = await tx
      .insert(platformRoles)
      .values({ userId: account.id, role })
      .onConflictDoNothing()
      .returning({ userId: platformRoles.userId });
    const granted = inserted.length > 0;
    if (granted) await capPrivilegedSessions(tx, account.id, privilegedSessionHours);
    return { userId: account.id, role, granted };
  });
}
