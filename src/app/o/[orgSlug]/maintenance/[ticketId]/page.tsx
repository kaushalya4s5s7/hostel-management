import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PriorityBadge, StatusBadge } from "@/components/maintenance/badges";
import { formatInstant } from "@/lib/dates";
import {
  TICKET_CATEGORY_LABELS,
  TICKET_EVENT_LABELS,
  TICKET_STATUS_LABELS,
  TICKET_TEAM_LABELS,
} from "@/lib/maintenance";
import { getPageCtx, roleAllows } from "@/server/identity";
import { getTicket, listAssignees, photoLimits } from "@/server/maintenance";
import { PhotosPanel } from "@/components/maintenance/photos-panel";
import { TicketActionsPanel } from "@/components/maintenance/ticket-actions";
import { orNotFound } from "../../properties/page-guard";
import {
  assignTicketAction,
  closeTicketAction,
  confirmTicketPhotoUploadAction,
  reopenTicketAction,
  requestTicketPhotoUploadAction,
  setTicketPriorityAction,
  updateTicketStatusAction,
} from "../actions";

async function load(orgSlug: string, ticketId: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "ticket.view")) notFound();
  const ticket = await orNotFound(getTicket(ctx, { ticketId }));
  return { ctx, ticket };
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/maintenance/[ticketId]">): Promise<Metadata> {
  const { orgSlug, ticketId } = await params;
  const { ticket } = await load(orgSlug, ticketId);
  return { title: ticket.title };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/** A ticket: its fields, location, responsible team and the whole timeline, oldest first. */
export default async function TicketPage({
  params,
}: PageProps<"/o/[orgSlug]/maintenance/[ticketId]">) {
  const { orgSlug, ticketId } = await params;
  const { ctx, ticket } = await load(orgSlug, ticketId);
  const base = `/o/${ctx.orgSlug}/maintenance`;
  const limits = photoLimits();
  const assignees = ticket.actions.assign
    ? await orNotFound(listAssignees(ctx, { propertyId: ticket.propertyId }))
    : [];

  return (
    <div className="max-w-3xl">
      <Link href={base} className={LINK_CLASS}>
        ← Maintenance
      </Link>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="font-heading text-3xl font-semibold tracking-tight break-words">
          {ticket.title}
        </h1>
        <PriorityBadge priority={ticket.priority} />
        <StatusBadge status={ticket.status} />
      </div>

      <dl className="mt-6 grid gap-x-8 gap-y-3 rounded-lg border bg-card p-5 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">Category</dt>
          <dd className="font-medium">{TICKET_CATEGORY_LABELS[ticket.category]}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Location</dt>
          <dd className="font-medium">
            {ticket.propertyName}
            {ticket.roomNumber ? ` · Room ${ticket.roomNumber}` : ""}
            {ticket.bedCode ? ` · ${ticket.bedCode}` : ""}
            {ticket.locationNote ? (
              <span className="block font-normal text-muted-foreground">{ticket.locationNote}</span>
            ) : null}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Responsible team</dt>
          <dd className="font-medium">
            {ticket.assigneeName ? (
              <>
                {ticket.assigneeName}
                {ticket.team ? ` (${TICKET_TEAM_LABELS[ticket.team]})` : ""}
                {ticket.assigneeInactive ? (
                  <span className="block text-destructive">Assignee no longer active</span>
                ) : null}
              </>
            ) : (
              "Not yet assigned"
            )}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Resident</dt>
          <dd className="font-medium">
            {ticket.residentName ? (
              ticket.residentId ? (
                <Link
                  href={`/o/${ctx.orgSlug}/residents/${ticket.residentId}`}
                  className="text-primary underline-offset-4 hover:underline"
                >
                  {ticket.residentName}
                </Link>
              ) : (
                ticket.residentName
              )
            ) : (
              "—"
            )}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Resolved</dt>
          <dd className="font-medium">
            {ticket.resolvedAt ? formatInstant(ticket.resolvedAt) : "—"}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Closed</dt>
          <dd className="font-medium">{ticket.closedAt ? formatInstant(ticket.closedAt) : "—"}</dd>
        </div>
      </dl>

      {roleAllows(ctx.role, "task.manage") && ctx.role !== "maintenance" ? (
        <p className="mt-4">
          <Link href={`${base}/tasks/new?ticket=${ticket.id}`} className={LINK_CLASS}>
            Create a task for this ticket
          </Link>
        </p>
      ) : null}

      <section aria-labelledby="description" className="mt-8">
        <h2 id="description" className="font-heading text-xl font-semibold">
          Description
        </h2>
        <p className="mt-2 break-words whitespace-pre-wrap">{ticket.description}</p>
      </section>

      <PhotosPanel
        orgSlug={ctx.orgSlug}
        ticketId={ticket.id}
        photos={ticket.photos.map((photo) => ({
          id: photo.id,
          uploadedAt: photo.uploadedAt?.toISOString() ?? null,
        }))}
        canAdd={ticket.actions.addPhoto}
        maxBytes={limits.maxBytes}
        maxPhotos={limits.maxPhotos}
        extra={{ orgSlug: ctx.orgSlug }}
        request={requestTicketPhotoUploadAction}
        confirm={confirmTicketPhotoUploadAction}
      />

      <TicketActionsPanel
        orgSlug={ctx.orgSlug}
        ticketId={ticket.id}
        status={ticket.status}
        priority={ticket.priority}
        assigneeMembershipId={ticket.assigneeMembershipId}
        can={{
          assign: ticket.actions.assign,
          setPriority: ticket.actions.setPriority,
          start: ticket.actions.start,
          resolve: ticket.actions.resolve,
          close: ticket.actions.close,
          reopen: ticket.actions.reopen,
        }}
        assignees={assignees.map((a) => ({
          membershipId: a.membershipId,
          name: a.name,
          role: a.role,
        }))}
        actions={{
          assign: assignTicketAction,
          setPriority: setTicketPriorityAction,
          updateStatus: updateTicketStatusAction,
          close: closeTicketAction,
          reopen: reopenTicketAction,
        }}
      />

      <section aria-labelledby="timeline" className="mt-12">
        <h2 id="timeline" className="font-heading text-xl font-semibold">
          Timeline
        </h2>
        <ol className="mt-4 flex flex-col gap-3">
          {ticket.events.map((event) => (
            <li key={event.id} className="rounded-lg border bg-card p-4 text-sm">
              <p className="font-medium">
                {TICKET_EVENT_LABELS[event.type]}
                {event.fromStatus && event.toStatus
                  ? `: ${TICKET_STATUS_LABELS[event.fromStatus]} → ${TICKET_STATUS_LABELS[event.toStatus]}`
                  : event.toStatus
                    ? `: ${TICKET_STATUS_LABELS[event.toStatus]}`
                    : ""}
              </p>
              <p className="text-muted-foreground">
                {formatInstant(event.createdAt)} · {event.actorName ?? "System"}
                {event.actorRole ? ` (${event.actorRole})` : ""}
              </p>
              {event.note ? <p className="mt-1 break-words">{event.note}</p> : null}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
