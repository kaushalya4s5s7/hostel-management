"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import { createTicket, createTicketSchema, type CreatedTicket } from "@/server/maintenance";

/*
 * Maintenance actions (doc 03 §3.3, `ticket.manage`). Each resolves the context from the
 * organisation slug first; the service authorises, scopes and audits.
 */

const orgSlug = z.string().max(64);

const create = action(createTicketSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  createTicket(await getCtx(orgSlug), input),
);

/**
 * `createTicket`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND` (property or resident
 * outside the caller's scope), `INVALID_TRANSITION` (archived property). A retry with the same
 * `idempotencyKey` returns the first ticket.
 */
export async function createTicketAction(input: unknown): Promise<Result<CreatedTicket>> {
  return create(input);
}
