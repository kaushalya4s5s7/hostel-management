import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Clock } from "../adapters/clock";
import type { Database } from "../db/client";
import { residents, type ticketEvents, tickets } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import type { FileStorage } from "../files";
import { authorize, type Access, type AuthzCtx } from "../identity/authorize";
import type { Permission } from "../identity/permissions";
import type { MailMessage } from "../mail";

/**
 * What the maintenance services need besides the request context; `database`, `clock`,
 * `limits`, `storage` and `deliver` are for tests (the app reads the env module, the system
 * clock, the configured storage and `sendMail`).
 */
export interface MaintenanceDeps {
  database?: Database;
  clock?: Clock;
  limits?: {
    PAGE_SIZE?: number;
    MAX_PAGE_SIZE?: number;
    MAX_UPLOAD_BYTES?: number;
    TICKET_MAX_PHOTOS?: number;
    TICKET_REOPEN_DAYS?: number;
    BETTER_AUTH_URL?: string;
    // billing (jobs and outbox, KD70)
    JOB_MAX_ATTEMPTS?: number;
    JOB_BATCH_SECONDS?: number;
    JOB_KICK_SECONDS?: number;
  };
  /** File storage (ticket photos); tests pass the local backend. */
  storage?: FileStorage;
  /** Mail delivery by the emergency-mail job; tests pass a capture or a throwing one. */
  deliver?: (message: MailMessage) => Promise<boolean>;
}

export const NOT_FOUND_MESSAGE = "We couldn't find that.";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id from a form or URL: checked to be a uuid before it reaches a query. */
export const idField = z.string().max(64);

/** A client-made key for a retryable write (ADR-008): a UUID. */
export const idempotencyKeyField = z.uuid({ error: "Reload the page and try again." });

export function notFound(): AppError {
  return new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
}

export function forbidden(): AppError {
  return new AppError("FORBIDDEN", "Your role doesn't allow this.");
}

/** The unique constraint a database error violated (SQLSTATE 23505), or null. */
export function uniqueViolation(error: unknown): string | null {
  const cause = (error as { cause?: { code?: string; constraint?: string } } | null)?.cause;
  return cause?.code === "23505" ? (cause.constraint ?? "") : null;
}

export function clockOf(deps: MaintenanceDeps): Clock {
  return deps.clock ?? { now: () => new Date() };
}

export function pageSizeOf(deps: MaintenanceDeps): number {
  const page = deps.limits?.PAGE_SIZE ?? env().PAGE_SIZE;
  const max = deps.limits?.MAX_PAGE_SIZE ?? env().MAX_PAGE_SIZE;
  return Math.min(page, max);
}

export function reopenDays(deps: MaintenanceDeps): number {
  return deps.limits?.TICKET_REOPEN_DAYS ?? env().TICKET_REOPEN_DAYS;
}

export function maxPhotos(deps: MaintenanceDeps): number {
  return deps.limits?.TICKET_MAX_PHOTOS ?? env().TICKET_MAX_PHOTOS;
}

/**
 * Triage roles (owner, admin, warden) hold `ticket.manage` in full; maintenance and residents
 * hold the ◐ cell. The permission check runs first, so an accountant or a read-only
 * organisation is refused before anything is read.
 */
export function isTriage(ctx: AuthzCtx, permission: Permission = "ticket.manage"): boolean {
  return authorize(ctx, permission) === "all";
}

/** Refuses a caller that isn't a triage role (`FORBIDDEN`), before any record is loaded. */
export function requireTriage(ctx: AuthzCtx): void {
  if (!isTriage(ctx)) throw forbidden();
}

export type TicketRecord = typeof tickets.$inferSelect;

export interface LoadedTicket {
  ticket: TicketRecord;
  /** The ◐ resolution: "all" for triage roles, "own" for the assignee or the resident. */
  access: Access;
  /** `residents.user_id` of the linked resident (the ownership test of a resident). */
  residentUserId: string | null;
}

/**
 * A ticket of the caller's organisation for `permission`, inside the tenant transaction.
 * Another organisation's id, an unknown one, a property outside the caller's scope, a
 * maintenance member's unassigned ticket and another resident's ticket are all `NOT_FOUND`
 * (RLS, `org_id` and `authorize()` agree); a visible one without the permission is
 * `FORBIDDEN`. `lock: "update"` takes the row lock first (every ticket write does, so two
 * writers serialise and the second sees the first one's status).
 */
export async function loadTicket(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: Permission,
  ticketId: string,
  lock?: "update",
): Promise<LoadedTicket> {
  authorize(ctx, permission);
  if (!UUID.test(ticketId)) throw notFound();
  const query = tx
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, ticketId), eq(tickets.orgId, ctx.orgId)));
  const [ticket] = lock ? await query.for(lock) : await query;
  if (!ticket) throw notFound();
  let residentUserId: string | null = null;
  if (ticket.residentId) {
    const [resident] = await tx
      .select({ userId: residents.userId })
      .from(residents)
      .where(and(eq(residents.id, ticket.residentId), eq(residents.orgId, ctx.orgId)));
    residentUserId = resident?.userId ?? null;
  }
  const access = authorize(ctx, permission, {
    orgId: ctx.orgId,
    propertyId: ticket.propertyId,
    residentUserId,
    assigneeMembershipId: ticket.assigneeMembershipId,
  });
  return { ticket, access, residentUserId };
}

/** What an audit row keeps of a ticket: states and ids, never text or contact details (N6). */
export function snapshotOf(row: TicketRecord) {
  return {
    status: row.status,
    priority: row.priority,
    category: row.category,
    propertyId: row.propertyId,
    roomId: row.roomId,
    bedId: row.bedId,
    residentId: row.residentId,
    assigneeMembershipId: row.assigneeMembershipId,
    team: row.team,
  };
}

/**
 * Appends one entry to a ticket's timeline, in the caller's transaction. Raw SQL on purpose:
 * `app_rw` may insert only the columns below (migration `maintenance_rls`), the database assigns
 * `id` and `created_at`, and the ORM would name them (as `default`) in its column list.
 */
export async function insertEvent(
  tx: Transaction,
  ctx: AuthzCtx,
  ticketId: string,
  event: {
    type: (typeof ticketEvents.$inferInsert)["type"];
    fromStatus?: TicketRecord["status"] | null;
    toStatus?: TicketRecord["status"] | null;
    note?: string | null;
  },
): Promise<number> {
  const { rows } = await tx.execute<{ id: string | number }>(sql`
    insert into ticket_events (org_id, ticket_id, type, from_status, to_status, note,
                               actor_user_id, actor_role)
    values (${ctx.orgId}, ${ticketId}, ${event.type}, ${event.fromStatus ?? null},
            ${event.toStatus ?? null}, ${event.note ?? null}, ${ctx.userId}, ${ctx.role})
    returning id`);
  // The event id (a bigserial): the dedup key of the notification written for it.
  return Number(rows[0]!.id);
}
