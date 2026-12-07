"use server";

import { z } from "zod";
import { retryReminderEmails, retryReminderEmailsSchema } from "@/server/communications";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";

/*
 * Reminder email actions (doc 03 §3.3, `billing.invoice`). The context comes from the
 * organisation slug first; the service authorises, scopes and audits.
 */

const orgSlug = z.string().max(64);

const retry = action(retryReminderEmailsSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  retryReminderEmails(await getCtx(orgSlug), input),
);

/**
 * `retryReminderEmails`: re-queues the failed reminder emails of one invoice (or, without
 * `invoiceId`, of the organisation in the caller's scope) under the attempt limit and returns the
 * count. Errors `FORBIDDEN`, `ORG_READ_ONLY`, `NOT_FOUND` (an invoice outside the scope).
 */
export async function retryReminderEmailsAction(
  input: unknown,
): Promise<Result<{ requeued: number }>> {
  return retry(input);
}
