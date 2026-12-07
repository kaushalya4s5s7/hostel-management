import "server-only";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { memberships, user } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { kickJobs } from "../jobs";
import { enqueue } from "../jobs/queue";
import type { AuthzCtx } from "../identity/authorize";
import { SCOPE_COVERS } from "./assignees";
import { insertEvent, type MaintenanceDeps, type TicketRecord } from "./common";
import { EMERGENCY_MAIL_JOB } from "./emergency-job";

/*
 * Emergency routing (F12.2, spec maintenance): when a ticket is created as `emergency` or
 * raised to it, the people who need to know are worked out inside the transaction (an
 * `emergency_routed` event records how many, never who) and one `maintenance.emergency_mail`
 * job per recipient is written to the outbox in the same transaction (KD70, ADR-023). A kick
 * after commit sends them; if it doesn't, the next runner call does. A rolled-back ticket
 * leaves no job, and a failed send is retried by the runner.
 */

/** Wardens and above are told about every emergency of their properties. */
const MANAGER_ROLES = ["owner", "admin", "warden"] as const;

/**
 * The active owners, admins and wardens whose scope covers the ticket's property, plus the
 * assignee, as distinct users with an address; writes the `emergency_routed` event and one
 * mail job each; returns the job ids to kick after commit. An accountant, an unassigned
 * maintenance member and a resident are never recipients.
 */
export async function routeEmergency(
  tx: Transaction,
  ctx: AuthzCtx,
  ticket: TicketRecord,
  deps: MaintenanceDeps,
): Promise<string[]> {
  const recipients = await tx
    .select({ userId: user.id, email: user.email })
    .from(memberships)
    .innerJoin(user, eq(user.id, memberships.userId))
    .where(
      and(
        eq(memberships.orgId, ctx.orgId),
        eq(memberships.status, "active"),
        or(
          and(
            inArray(memberships.role, [...MANAGER_ROLES]),
            SCOPE_COVERS(ctx.orgId, ticket.propertyId),
          ),
          ticket.assigneeMembershipId
            ? eq(memberships.id, ticket.assigneeMembershipId)
            : sql`false`,
        ),
      ),
    );
  const distinct = [...new Map(recipients.map((row) => [row.userId, row.email])).entries()].filter(
    ([, email]) => Boolean(email),
  );

  const count = distinct.length;
  await insertEvent(tx, ctx, ticket.id, {
    type: "emergency_routed",
    note: `Emergency alert sent to ${count} ${count === 1 ? "person" : "people"}`,
  });

  // Lowering a ticket and raising it again routes again: the dedup key carries which routing
  // this is (the event just written is the nth), so only a retry of one routing is a no-op.
  const { rows } = await tx.execute<{ n: string }>(
    sql`select count(*)::text as n from ticket_events
         where org_id = ${ctx.orgId} and ticket_id = ${ticket.id} and type = 'emergency_routed'`,
  );
  const routing = Number(rows[0]?.n ?? 1);
  const jobIds: string[] = [];
  for (const [userId] of distinct) {
    jobIds.push(
      await enqueue(tx, {
        orgId: ctx.orgId,
        type: EMERGENCY_MAIL_JOB,
        payload: { ticketId: ticket.id, userId },
        dedupKey: `emergency:${ticket.id}:${routing}:${userId}`,
        maxAttempts: deps.limits?.JOB_MAX_ATTEMPTS,
      }),
    );
  }
  return jobIds;
}

/**
 * Sends the mail of a committed emergency by kicking its jobs for at most `JOB_KICK_SECONDS`.
 * It never throws: the jobs are durable, so a failed or skipped send is finished later by the
 * runner (the logger and the mail delivery already swallow their own failures).
 */
export async function kickEmergencyMail(
  orgId: string,
  jobIds: readonly string[],
  deps: MaintenanceDeps,
): Promise<void> {
  await kickJobs(orgId, jobIds, {
    database: deps.database,
    clock: deps.clock,
    limits: deps.limits,
    services: { deliver: deps.deliver, baseUrl: deps.limits?.BETTER_AUTH_URL },
  });
}
