import "server-only";
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { headers } from "next/headers";
import { CLIENT_IP_HEADER } from "@/lib/client-ip";
import { systemClock, type Clock } from "../adapters/clock";
import { db, type Database } from "../db/client";
import type { OrgRole } from "@/lib/roles";
import { recordAudit } from "../audit/record";
import { session } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { requestLogger, type Logger } from "../logger";
import { auth } from "./auth";
import { isDemoAccount } from "./demo";
import { highestRolePerOrg } from "./memberships";

/** One of the user's active sessions, as the account security page shows it (no token). */
export interface SessionSummary {
  id: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  userAgent: string | null;
  ipAddress: string | null;
}

/** The signed-in user and session for this request, or null (database read, no cache). */
export async function currentSession() {
  return auth().api.getSession({ headers: await headers() });
}

/** The client address the proxy resolved for this request (null when it could not). */
export async function requestClientIp(): Promise<string | null> {
  return (await headers()).get(CLIENT_IP_HEADER);
}

interface Deps {
  database?: Database;
  clock?: Clock;
  logger?: Logger;
}

/**
 * The user's sessions that have not expired (nor passed a privileged cap), newest use first.
 * `onlySessionId` narrows the list to that one session: a shared demo account sees only the
 * visitor's own, never other visitors' devices and addresses (`accountSessionScope`).
 */
export async function listUserSessions(
  userId: string,
  deps: Deps = {},
  onlySessionId?: string,
): Promise<SessionSummary[]> {
  const database = deps.database ?? db();
  const now = (deps.clock ?? systemClock).now();
  return database
    .select({
      id: session.id,
      createdAt: session.createdAt,
      lastSeenAt: session.updatedAt,
      expiresAt: session.expiresAt,
      userAgent: session.userAgent,
      ipAddress: session.ipAddress,
    })
    .from(session)
    .where(
      and(
        eq(session.userId, userId),
        onlySessionId === undefined ? undefined : eq(session.id, onlySessionId),
        gt(session.expiresAt, now),
        or(isNull(session.absoluteExpiresAt), gt(session.absoluteExpiresAt, now)),
      ),
    )
    .orderBy(desc(session.updatedAt));
}

/**
 * Ends one of the user's own sessions by deleting its row (ADR-004: revocation = delete); the
 * next request with that cookie is signed out. Another user's session id is `NOT_FOUND`, the
 * same as one that doesn't exist, and so is any session but `onlySessionId` when given (a demo
 * account ends only the visitor's own). Logged as `auth.session_revoked` (no token).
 *
 * Audited as `session.ended` (spec "Audit", AC20, KD5) in each organisation where the user holds
 * an active membership, acting in their highest role there; the entity is the session (its id,
 * never its token). The delete shares the first organisation's transaction, so it and that row
 * commit together; the other organisations' rows follow in their own transactions (RLS admits
 * one organisation per transaction). A user with no membership gets the log line only.
 */
export async function endSession(
  userId: string,
  sessionId: string,
  deps: Deps = {},
  onlySessionId?: string,
) {
  if (onlySessionId !== undefined && sessionId !== onlySessionId) {
    throw new AppError("NOT_FOUND", "That session no longer exists.");
  }
  const database = deps.database ?? db();
  const remove = async (tx: Database | Transaction) => {
    const deleted = await tx
      .delete(session)
      .where(and(eq(session.id, sessionId), eq(session.userId, userId)))
      .returning({ id: session.id });
    if (deleted.length === 0) throw new AppError("NOT_FOUND", "That session no longer exists.");
  };
  const audit = (tx: Transaction, orgId: string, role: OrgRole) =>
    recordAudit(tx, {
      orgId,
      actor: { userId, role },
      action: "session.ended",
      entity: { type: "session", id: sessionId },
    });

  const orgs = [...(await highestRolePerOrg(database, userId))];
  const [first, ...rest] = orgs;
  if (!first) {
    await remove(database);
  } else {
    await withTenant(
      { orgId: first[0] },
      async (tx) => {
        await remove(tx);
        await audit(tx, first[0], first[1]);
      },
      database,
    );
    for (const [orgId, role] of rest) {
      await withTenant({ orgId }, (tx) => audit(tx, orgId, role), database);
    }
  }
  (await requestLogger(deps.logger)).info(
    { reason: "auth.session_revoked", userId },
    "session ended by the user",
  );
}

/**
 * Which of a user's sessions the account page may show and end: all of them, or only the
 * current one for a shared demo account (ADR-021).
 */
export async function accountSessionScope(
  userId: string,
  currentSessionId: string,
  deps: Deps = {},
): Promise<string | undefined> {
  return (await isDemoAccount(deps.database ?? db(), userId)) ? currentSessionId : undefined;
}
