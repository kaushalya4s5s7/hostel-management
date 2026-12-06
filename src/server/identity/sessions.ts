import "server-only";
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { headers } from "next/headers";
import { CLIENT_IP_HEADER } from "@/lib/client-ip";
import { systemClock, type Clock } from "../adapters/clock";
import { db, type Database } from "../db/client";
import { session } from "../db/schema";
import { AppError } from "../errors";
import { requestLogger, type Logger } from "../logger";
import { auth } from "./auth";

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

/** The user's sessions that have not expired (nor passed a privileged cap), newest use first. */
export async function listUserSessions(userId: string, deps: Deps = {}): Promise<SessionSummary[]> {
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
        gt(session.expiresAt, now),
        or(isNull(session.absoluteExpiresAt), gt(session.absoluteExpiresAt, now)),
      ),
    )
    .orderBy(desc(session.updatedAt));
}

/**
 * Ends one of the user's own sessions by deleting its row (ADR-004: revocation = delete); the
 * next request with that cookie is signed out. Another user's session id is `NOT_FOUND`, the
 * same as one that doesn't exist. Logged as `auth.session_revoked` (no token).
 */
export async function endSession(userId: string, sessionId: string, deps: Deps = {}) {
  const database = deps.database ?? db();
  const deleted = await database
    .delete(session)
    .where(and(eq(session.id, sessionId), eq(session.userId, userId)))
    .returning({ id: session.id });
  if (deleted.length === 0) throw new AppError("NOT_FOUND", "That session no longer exists.");
  (await requestLogger(deps.logger)).info(
    { reason: "auth.session_revoked", userId },
    "session ended by the user",
  );
}
