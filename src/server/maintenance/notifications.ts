import "server-only";
import { eq, and } from "drizzle-orm";
import { notify } from "../communications";
import { memberships, organizations } from "../db/schema";
import type { Transaction } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import type { TicketRecord } from "./common";

/*
 * In-app notices for routine ticket changes (spec communications "Ticket notifications"), written
 * in the same transaction as the ticket event. The titles are fixed sentences: no ticket title,
 * description, note or contact data (F13.3). The ticket event is already audited, so the notice
 * is not audited separately. Creating a ticket, emergency routing, tasks and photos notify nobody.
 */

type Change = "assign" | "resolve" | "close" | "reopen";

export async function notifyTicketChange(
  tx: Transaction,
  ctx: AuthzCtx,
  input: {
    change: Change;
    ticket: TicketRecord;
    eventId: number;
    residentUserId: string | null;
    now: Date;
  },
): Promise<void> {
  const { change, ticket, eventId, residentUserId, now } = input;
  // A reopen by staff is the office's own correction: only a resident's reopen notifies.
  if (change === "reopen" && ctx.role !== "resident") return;
  const dedupKey = `ticket:${ticket.id}:event:${eventId}`;

  let assigneeUserId: string | null = null;
  if (ticket.assigneeMembershipId && (change === "assign" || change === "reopen")) {
    const [member] = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(
        and(eq(memberships.id, ticket.assigneeMembershipId), eq(memberships.orgId, ctx.orgId)),
      );
    assigneeUserId = member?.userId ?? null;
  }

  const send = (userIds: string[], title: string, link: string) =>
    notify(tx, ctx, { userIds, kind: "ticket_update", title, link, dedupKey, now });
  const staffLink = async () => {
    const [org] = await tx
      .select({ slug: organizations.slug })
      .from(organizations)
      .where(eq(organizations.id, ctx.orgId));
    return `/o/${org!.slug}/maintenance/${ticket.id}`;
  };
  const portalLink = `/portal/complaints/${ticket.id}`;

  if (change === "assign") {
    if (assigneeUserId)
      await send([assigneeUserId], "A complaint was assigned to you", await staffLink());
    if (residentUserId) await send([residentUserId], "Your complaint was assigned", portalLink);
  } else if (change === "resolve") {
    if (residentUserId) await send([residentUserId], "Your complaint was resolved", portalLink);
  } else if (change === "close") {
    if (residentUserId) await send([residentUserId], "Your complaint was closed", portalLink);
  } else if (assigneeUserId) {
    await send([assigneeUserId], "A complaint you worked on was reopened", await staffLink());
  }
}
