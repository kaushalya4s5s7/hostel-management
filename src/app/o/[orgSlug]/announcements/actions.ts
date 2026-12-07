"use server";

import { z } from "zod";
import {
  cancelScheduledAnnouncement,
  cancelScheduledAnnouncementSchema,
  previewAudience,
  previewAudienceSchema,
  scheduleAnnouncement,
  scheduleAnnouncementSchema,
  type ScheduledAnnouncementResult,
  publishAnnouncement,
  retryFailedEmails,
  retryFailedEmailsSchema,
  sendAnnouncementEmails,
  sendAnnouncementEmailsSchema,
  publishAnnouncementSchema,
  type AudiencePreview,
  type PublishedAnnouncement,
  type SendResult,
} from "@/server/communications";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";

/*
 * Announcement actions (doc 03 §3.3, `announcement.publish`). Each resolves the context from the
 * organisation slug first; the service authorises, scopes and audits.
 */

const orgSlug = z.string().max(64);

const publish = action(
  publishAnnouncementSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => publishAnnouncement(await getCtx(orgSlug), input),
);

/**
 * `publishAnnouncement`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `ORG_READ_ONLY`, `NOT_FOUND`
 * (a property outside the caller's scope), `AUDIENCE_EMPTY`, `AUDIENCE_TOO_LARGE`,
 * `RATE_LIMITED`. A retry with the same `idempotencyKey` returns the first announcement.
 */
export async function publishAnnouncementAction(
  input: unknown,
): Promise<Result<PublishedAnnouncement>> {
  return publish(input);
}

const preview = action(previewAudienceSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  previewAudience(await getCtx(orgSlug), input),
);

/** `previewAudience`: the live counts on the publish form. */
export async function previewAudienceAction(input: unknown): Promise<Result<AudiencePreview>> {
  return preview(input);
}

const send = action(
  sendAnnouncementEmailsSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => sendAnnouncementEmails(await getCtx(orgSlug), input),
);

/**
 * `sendAnnouncementEmails` (`announcement.publish`): sends one batch of queued emails and returns
 * `{sent, failed, skipped, remaining}`; the detail page calls it again while `remaining > 0`.
 * Errors `NOT_FOUND`, `FORBIDDEN`, `ORG_READ_ONLY`.
 */
export async function sendAnnouncementEmailsAction(input: unknown): Promise<Result<SendResult>> {
  return send(input);
}

const retry = action(retryFailedEmailsSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  retryFailedEmails(await getCtx(orgSlug), input),
);

/** `retryFailedEmails` (`announcement.publish`): re-queues failed emails under the attempt limit. */
export async function retryFailedEmailsAction(
  input: unknown,
): Promise<Result<{ requeued: number }>> {
  return retry(input);
}

const schedule = action(
  scheduleAnnouncementSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) =>
    scheduleAnnouncement(await getCtx(orgSlug), {
      ...input,
      publishAt: input.publishAt.toISOString(),
    }),
);

/**
 * `scheduleAnnouncement` (`announcement.publish`): like publish, with `publishAt` (an ISO instant,
 * 5 minutes to 30 days ahead). Errors `VALIDATION_FAILED` (on `publishAt` too), `FORBIDDEN`,
 * `ORG_READ_ONLY`, `NOT_FOUND`, `RATE_LIMITED`. A retry with the same `idempotencyKey` returns
 * the first one.
 */
export async function scheduleAnnouncementAction(
  input: unknown,
): Promise<Result<ScheduledAnnouncementResult>> {
  return schedule(input);
}

const cancelScheduled = action(
  cancelScheduledAnnouncementSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => cancelScheduledAnnouncement(await getCtx(orgSlug), input),
);

/** `cancelScheduledAnnouncement`: errors `NOT_FOUND`, `FORBIDDEN`, `ORG_READ_ONLY`, `INVALID_TRANSITION`. */
export async function cancelScheduledAnnouncementAction(
  input: unknown,
): Promise<Result<{ cancelled: boolean }>> {
  return cancelScheduled(input);
}
