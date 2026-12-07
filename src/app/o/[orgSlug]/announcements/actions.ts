"use server";

import { z } from "zod";
import {
  audienceSchema,
  previewAudience,
  publishAnnouncement,
  publishAnnouncementSchema,
  type AudiencePreview,
  type PublishedAnnouncement,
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

const preview = action(audienceSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  previewAudience(await getCtx(orgSlug), input),
);

/** `previewAudience`: the live counts on the publish form. */
export async function previewAudienceAction(input: unknown): Promise<Result<AudiencePreview>> {
  return preview(input);
}
