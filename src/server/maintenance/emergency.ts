import "server-only";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { TICKET_CATEGORY_LABELS } from "@/lib/maintenance";
import { beds, memberships, organizations, properties, rooms, user } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { env } from "../env";
import { requestLogger } from "../logger";
import { sendMail, ticketEmergencyMail, type MailMessage } from "../mail";
import type { AuthzCtx } from "../identity/authorize";
import { SCOPE_COVERS } from "./assignees";
import { insertEvent, type MaintenanceDeps, type TicketRecord } from "./common";

/*
 * Emergency routing (F12.2, spec maintenance): when a ticket is created as `emergency` or
 * raised to it, the people who need to know are worked out inside the transaction (an
 * `emergency_routed` event records how many, never who), and one mail each goes out after
 * commit through `sendMail()`, which never throws. KD70: until the outbox exists (feature 5),
 * a crash between the commit and the send loses the mail; the event is the durable trace.
 */

/** Wardens and above are told about every emergency of their properties. */
const MANAGER_ROLES = ["owner", "admin", "warden"] as const;

/** Mail the transaction decided on, to be handed to delivery after it commits. */
export type PendingMail = MailMessage;

function origin(deps: MaintenanceDeps): string {
  return (
    deps.limits?.BETTER_AUTH_URL ??
    (deps.limits ? "http://localhost:3000" : (env().BETTER_AUTH_URL ?? "http://localhost:3000"))
  );
}

/**
 * The active owners, admins and wardens whose scope covers the ticket's property, plus the
 * assignee, as distinct users with an address; writes the `emergency_routed` event; returns the
 * mail to send after commit. An accountant, an unassigned maintenance member and a resident are
 * never recipients.
 */
export async function routeEmergency(
  tx: Transaction,
  ctx: AuthzCtx,
  ticket: TicketRecord,
  deps: MaintenanceDeps,
): Promise<PendingMail[]> {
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

  const [place] = await tx
    .select({
      orgName: organizations.name,
      orgSlug: organizations.slug,
      isDemo: organizations.isDemo,
      propertyName: properties.name,
      roomNumber: rooms.number,
      bedCode: beds.code,
    })
    .from(properties)
    .innerJoin(organizations, eq(organizations.id, properties.orgId))
    .leftJoin(rooms, eq(rooms.id, ticket.roomId ?? sql`null`))
    .leftJoin(beds, eq(beds.id, ticket.bedId ?? sql`null`))
    .where(and(eq(properties.id, ticket.propertyId), eq(properties.orgId, ctx.orgId)));

  const count = distinct.length;
  await insertEvent(tx, ctx, ticket.id, {
    type: "emergency_routed",
    note: `Emergency alert sent to ${count} ${count === 1 ? "person" : "people"}`,
  });

  const location = [
    place!.roomNumber ? `Room ${place!.roomNumber}` : null,
    place!.bedCode ? `Bed ${place!.bedCode}` : null,
    ticket.locationNote,
  ]
    .filter(Boolean)
    .join(" · ");
  const link = new URL(`/o/${place!.orgSlug}/maintenance/${ticket.id}`, origin(deps)).toString();
  const content = ticketEmergencyMail({
    organizationName: place!.orgName,
    propertyName: place!.propertyName,
    location: location || "Not given",
    category: TICKET_CATEGORY_LABELS[ticket.category],
    title: ticket.title,
    link,
  });
  return distinct.map(([, email]) => ({
    ...content,
    to: email,
    orgId: ctx.orgId,
    // ADR-021: mail of the demo organisation is captured, never sent.
    demo: place!.isDemo,
  }));
}

/**
 * Hands the mail to delivery after commit. `sendMail` never throws; a delivery function from a
 * test may, and a failure is logged (kind and organisation, never an address) without undoing
 * the ticket.
 */
export async function sendEmergencyMail(
  mails: readonly PendingMail[],
  deps: MaintenanceDeps,
): Promise<void> {
  const deliver = deps.deliver ?? sendMail;
  await Promise.all(
    mails.map(async (mail) => {
      try {
        await deliver(mail);
      } catch (error) {
        try {
          (await requestLogger()).error(
            {
              reason: "mail.send_failed",
              kind: mail.kind,
              orgId: mail.orgId,
              errorName: error instanceof Error ? error.name : typeof error,
            },
            "mail send failed",
          );
        } catch {
          // Logging must not undo the ticket either.
        }
      }
    }),
  );
}
