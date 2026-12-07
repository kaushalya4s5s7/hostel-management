"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import {
  grantSupportAccess,
  grantSupportAccessSchema,
  openCase,
  openCaseSchema,
  replySchema,
  replyToCase,
  revokeSupportAccess,
  revokeSupportAccessSchema,
} from "@/server/support";

/*
 * Support actions of an organisation (doc 03 §3.3): cases (`support.open`) and support access
 * grants (`org.owner`). Each resolves the context from the organisation slug first.
 */

const orgSlug = z.string().max(64);

const open = action(openCaseSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  openCase(await getCtx(orgSlug), input),
);
const reply = action(replySchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  replyToCase(await getCtx(orgSlug), input),
);
const grant = action(grantSupportAccessSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  grantSupportAccess(await getCtx(orgSlug), input),
);
const revoke = action(
  revokeSupportAccessSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => revokeSupportAccess(await getCtx(orgSlug), input),
);

/** `openCase`: errors `VALIDATION_FAILED`, `FORBIDDEN`. */
export async function openCaseAction(input: unknown): Promise<Result<{ caseId: string }>> {
  return open(input);
}

/** `replyToCase`: errors `NOT_FOUND`, `VALIDATION_FAILED`, `FORBIDDEN`. */
export async function replyToCaseAction(input: unknown): Promise<Result<{ messageId: string }>> {
  return reply(input);
}

/** `grantSupportAccess` (owner): errors `VALIDATION_FAILED`, `CONFLICT`, `FORBIDDEN`. */
export async function grantSupportAccessAction(
  input: unknown,
): Promise<Result<{ grantId: string; expiresAt: Date }>> {
  return grant(input);
}

/** `revokeSupportAccess` (owner): errors `NOT_FOUND`, `FORBIDDEN`. */
export async function revokeSupportAccessAction(
  input: unknown,
): Promise<Result<{ grantId: string }>> {
  return revoke(input);
}
