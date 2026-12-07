import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { TICKET_CATEGORY_LABELS } from "@/lib/maintenance";
import { beds, organizations, properties, rooms, tickets, user } from "../db/schema";
import { env } from "../env";
import { AppError } from "../errors";
import type { JobHandler } from "../jobs/registry";
import { sendMail, ticketEmergencyMail } from "../mail";

/** The job type `routeEmergency` enqueues, one per recipient (KD70, ADR-023). */
export const EMERGENCY_MAIL_JOB = "maintenance.emergency_mail";

/**
 * Renders and sends one emergency alert (job `maintenance.emergency_mail`, payload
 * `{ticketId, userId}`). It loads the ticket and the recipient's address inside the tenant, so
 * the payload holds ids only. A ticket or recipient that no longer exists ends the job quietly;
 * a send that reports failure throws, so the runner retries it (delivery is at least once).
 */
export const handleEmergencyMail: JobHandler = async (tx, job, context) => {
  const ticketId = String(job.payload.ticketId ?? "");
  const userId = String(job.payload.userId ?? "");

  const [ticket] = await tx
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, ticketId), eq(tickets.orgId, job.orgId)));
  const [recipient] = await tx.select({ email: user.email }).from(user).where(eq(user.id, userId));
  if (!ticket || !recipient?.email) return { done: true };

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
    .where(and(eq(properties.id, ticket.propertyId), eq(properties.orgId, job.orgId)));
  if (!place) return { done: true };

  const location = [
    place.roomNumber ? `Room ${place.roomNumber}` : null,
    place.bedCode ? `Bed ${place.bedCode}` : null,
    ticket.locationNote,
  ]
    .filter(Boolean)
    .join(" · ");
  const origin = context.services.baseUrl ?? env().BETTER_AUTH_URL ?? "http://localhost:3000";
  const content = ticketEmergencyMail({
    organizationName: place.orgName,
    propertyName: place.propertyName,
    location: location || "Not given",
    category: TICKET_CATEGORY_LABELS[ticket.category],
    title: ticket.title,
    link: new URL(`/o/${place.orgSlug}/maintenance/${ticket.id}`, origin).toString(),
  });
  const deliver = context.services.deliver ?? sendMail;
  const sent = await deliver({
    ...content,
    to: recipient.email,
    orgId: job.orgId,
    // ADR-021: mail of the demo organisation is captured, never sent.
    demo: place.isDemo,
  });
  // The address is never in the error: the runner records the code or class name only.
  if (!sent) throw new AppError("INTERNAL", "mail was not delivered");
  return { done: true };
};
