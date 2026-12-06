import "server-only";
import { and, asc, desc, eq, exists, sql, type SQL } from "drizzle-orm";
import { redact } from "@/lib/redact";
import { db, type Database } from "../db/client";
import { auditLog, memberships, user } from "../db/schema";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { actionLabel } from "./actions";
import { parseActivityQuery, type ActivityQuery } from "./activity-query";

/** Someone who has been a member of the organisation (active or revoked): a filter option. */
export interface ActivityActor {
  userId: string;
  name: string;
  email: string;
}

/** One audit entry as the activity page shows it (AC14). */
export interface ActivityEntry {
  /** The audit row's id (a bigint, as text). */
  id: string;
  at: Date;
  action: string;
  actionLabel: string;
  entity: { type: string; id: string };
  /** Named only when the actor is (or was) a member of this organisation. */
  actor: { name: string; email: string } | null;
  /** The role the actor acted in, as recorded. */
  actorRole: string | null;
  /** True when no person acted (jobs, webhooks). */
  system: boolean;
  reason: string | null;
  requestId: string | null;
  /** Snapshots, redacted when written and again here. */
  before: unknown;
  after: unknown;
}

export interface ActivityPage {
  entries: ActivityEntry[];
  actors: ActivityActor[];
  page: number;
  pageSize: number;
  hasPrevious: boolean;
  hasNext: boolean;
}

/**
 * The organisation's audit entries, newest first (created_at, then id, both descending, so the
 * order is stable across pages), one page at a time, optionally for one actor and one action
 * (AC14, A5). `audit.view` only (owner, admin). Everything is read inside `withTenant`, so RLS
 * applies on top of the explicit organisation filter. An actor id that isn't a member of this
 * organisation is refused with VALIDATION_FAILED; actors are named only through this
 * organisation's memberships, never through another organisation's.
 */
export async function listActivity(
  ctx: AuthzCtx,
  query: ActivityQuery,
  database: Database = db(),
): Promise<ActivityPage> {
  authorize(ctx, "audit.view");
  return withTenant(
    ctx,
    async (tx) => {
      const actors = await tx
        .selectDistinct({ userId: user.id, name: user.name, email: user.email })
        .from(memberships)
        .innerJoin(user, eq(user.id, memberships.userId))
        .where(eq(memberships.orgId, ctx.orgId))
        .orderBy(asc(user.name), asc(user.email), asc(user.id));

      if (query.actor && !actors.some((actor) => actor.userId === query.actor)) {
        throw new AppError("VALIDATION_FAILED", "Some filters need attention.", {
          actor: ["Choose a person from the list."],
        });
      }

      const conditions: SQL[] = [eq(auditLog.orgId, ctx.orgId)];
      if (query.actor) conditions.push(eq(auditLog.actorUserId, query.actor));
      if (query.action) conditions.push(eq(auditLog.action, query.action));

      // The actor's name only if they hold (or held) a membership here.
      const member = exists(
        tx
          .select({ one: sql`1` })
          .from(memberships)
          .where(
            and(
              eq(memberships.orgId, auditLog.orgId),
              eq(memberships.userId, auditLog.actorUserId),
            ),
          ),
      );
      const rows = await tx
        .select({
          id: sql<string>`${auditLog.id}::text`,
          at: auditLog.createdAt,
          action: auditLog.action,
          entityType: auditLog.entityType,
          entityId: auditLog.entityId,
          actorUserId: auditLog.actorUserId,
          actorRole: auditLog.actorRole,
          reason: auditLog.reason,
          requestId: auditLog.requestId,
          before: auditLog.before,
          after: auditLog.after,
          actorName: user.name,
          actorEmail: user.email,
        })
        .from(auditLog)
        .leftJoin(user, and(eq(user.id, auditLog.actorUserId), member))
        .where(and(...conditions))
        .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
        .limit(query.pageSize + 1)
        .offset(query.offset);

      const entries = rows.slice(0, query.pageSize).map((row): ActivityEntry => ({
        id: row.id,
        at: row.at,
        action: row.action,
        actionLabel: actionLabel(row.action),
        entity: { type: row.entityType, id: row.entityId },
        actor:
          row.actorName !== null && row.actorEmail !== null
            ? { name: row.actorName, email: row.actorEmail }
            : null,
        actorRole: row.actorRole,
        system: row.actorUserId === null,
        reason: row.reason,
        requestId: row.requestId,
        before: redact(row.before),
        after: redact(row.after),
      }));
      return {
        entries,
        actors,
        page: query.page,
        pageSize: query.pageSize,
        hasPrevious: query.page > 1,
        hasNext: rows.length > query.pageSize,
      };
    },
    database,
  );
}

export type ActivityResult =
  | { ok: true; data: ActivityPage }
  | { ok: false; error: { code: "VALIDATION_FAILED"; fieldErrors: Record<string, string[]> } };

/**
 * For the activity page: parse the search params (env page limits) and list. Invalid params
 * come back as VALIDATION_FAILED for an inline error state; FORBIDDEN and anything else throw.
 */
export async function loadActivity(
  ctx: AuthzCtx,
  params: Record<string, string | string[] | undefined>,
): Promise<ActivityResult> {
  try {
    const { PAGE_SIZE, MAX_PAGE_SIZE } = env();
    const query = parseActivityQuery(params, { pageSize: PAGE_SIZE, maxPageSize: MAX_PAGE_SIZE });
    return { ok: true, data: await listActivity(ctx, query) };
  } catch (error) {
    if (error instanceof AppError && error.code === "VALIDATION_FAILED") {
      return {
        ok: false,
        error: { code: "VALIDATION_FAILED", fieldErrors: error.fieldErrors ?? {} },
      };
    }
    throw error;
  }
}
