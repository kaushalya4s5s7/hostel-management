import type { Metadata } from "next";
import Link from "next/link";
import { ComplaintActions } from "@/components/maintenance/complaint-actions";
import { PriorityBadge, StatusBadge } from "@/components/maintenance/badges";
import { PhotosPanel } from "@/components/maintenance/photos-panel";
import { formatInstant } from "@/lib/dates";
import {
  TICKET_CATEGORY_LABELS,
  TICKET_EVENT_LABELS,
  TICKET_STATUS_LABELS,
  TICKET_TEAM_LABELS,
} from "@/lib/maintenance";
import { getPortalCtx } from "@/server/identity";
import { getTicket, photoLimits } from "@/server/maintenance";
import { orNotFound } from "@/app/o/[orgSlug]/properties/page-guard";
import {
  confirmComplaintPhotoUploadAction,
  confirmResolutionAction,
  reopenComplaintAction,
  requestComplaintPhotoUploadAction,
} from "../actions";

async function load(ticketId: string) {
  const ctx = await getPortalCtx();
  const ticket = await orNotFound(getTicket(ctx, { ticketId }));
  return { ctx, ticket };
}

export async function generateMetadata({
  params,
}: PageProps<"/portal/complaints/[ticketId]">): Promise<Metadata> {
  const { ticket } = await load((await params).ticketId);
  return { title: ticket.title };
}

/**
 * One complaint (F15.1): status, who has it and which team, how it was resolved and when, every
 * event of its timeline, photos, and the resident's own confirm or reopen.
 */
export default async function ComplaintPage({
  params,
}: PageProps<"/portal/complaints/[ticketId]">) {
  const { ctx, ticket } = await load((await params).ticketId);
  const limits = photoLimits();
  const former = ctx.portalAccess === "former";
  return (
    <>
      <Link
        href="/portal/complaints"
        className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        ← Complaints
      </Link>
      <h1 className="mt-2 font-heading text-3xl font-semibold tracking-tight break-words">
        {ticket.title}
      </h1>
      <p className="mt-3 flex flex-wrap gap-2">
        <StatusBadge status={ticket.status} />
        <PriorityBadge priority={ticket.priority} />
      </p>

      <dl className="mt-6 flex flex-col gap-3 rounded-lg border bg-card p-5 text-sm">
        <div>
          <dt className="text-muted-foreground">About</dt>
          <dd className="font-medium">
            {TICKET_CATEGORY_LABELS[ticket.category]} · {ticket.propertyName}
            {ticket.locationNote ? ` · ${ticket.locationNote}` : ""}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Handled by</dt>
          <dd className="font-medium">
            {ticket.assigneeName
              ? `${ticket.assigneeName}${ticket.team ? ` (${TICKET_TEAM_LABELS[ticket.team]})` : ""}`
              : "Not yet assigned"}
          </dd>
        </div>
        {ticket.resolvedAt ? (
          <div>
            <dt className="text-muted-foreground">Resolved</dt>
            <dd className="font-medium">{formatInstant(ticket.resolvedAt)}</dd>
          </div>
        ) : null}
        {ticket.resolutionNote ? (
          <div>
            <dt className="text-muted-foreground">How it was resolved</dt>
            <dd className="font-medium break-words">{ticket.resolutionNote}</dd>
          </div>
        ) : null}
      </dl>

      <p className="mt-6 break-words whitespace-pre-wrap">{ticket.description}</p>

      <ComplaintActions
        ticketId={ticket.id}
        status={ticket.status}
        can={{
          confirm: ticket.actions.confirm && !former,
          reopen: ticket.actions.reopen && !former,
        }}
        confirm={confirmResolutionAction}
        reopen={reopenComplaintAction}
      />

      <PhotosPanel
        orgSlug={ctx.orgSlug}
        ticketId={ticket.id}
        photos={ticket.photos.map((photo) => ({
          id: photo.id,
          uploadedAt: photo.uploadedAt?.toISOString() ?? null,
        }))}
        canAdd={ticket.actions.addPhoto && !former}
        maxBytes={limits.maxBytes}
        maxPhotos={limits.maxPhotos}
        request={requestComplaintPhotoUploadAction}
        confirm={confirmComplaintPhotoUploadAction}
      />

      <section aria-labelledby="timeline" className="mt-10">
        <h2 id="timeline" className="font-heading text-xl font-semibold">
          What happened
        </h2>
        <ol className="mt-4 flex flex-col gap-3">
          {ticket.events.map((event) => (
            <li key={event.id} className="rounded-lg border bg-card p-4 text-sm">
              <p className="font-medium">
                {TICKET_EVENT_LABELS[event.type]}
                {event.toStatus ? `: ${TICKET_STATUS_LABELS[event.toStatus]}` : ""}
              </p>
              <p className="text-muted-foreground">
                {formatInstant(event.createdAt)} · {event.actorName ?? "System"}
              </p>
              {event.note ? <p className="mt-1 break-words">{event.note}</p> : null}
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
