"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { requestOrgExport, type RequestedExport } from "@/server/export";
import { getCtx } from "@/server/identity";
import { reopenOrganisation, requestClosure, requestClosureSchema } from "@/server/subscriptions";

/*
 * Account & data actions of an organisation (doc 03 §3.3): the organisation export
 * (`org.export`). Each resolves the context from the organisation slug first.
 */

const exportInput = z.strictObject({ orgSlug: z.string().max(64) });

const exportData = action(exportInput, async ({ orgSlug }) => {
  const result = await requestOrgExport(await getCtx(orgSlug));
  revalidatePath(`/o/${orgSlug}/account`);
  return result;
});

/** `requestOrgExport` (owner): errors `FORBIDDEN`, `RATE_LIMITED`, `TOO_MANY_ROWS`. */
export async function requestOrgExportAction(input: unknown): Promise<Result<RequestedExport>> {
  return exportData(input);
}

const close = action(
  requestClosureSchema.extend({ orgSlug: z.string().max(64) }),
  async ({ orgSlug, ...input }) => {
    const result = await requestClosure(await getCtx(orgSlug), input);
    revalidatePath(`/o/${orgSlug}`, "layout");
    return result;
  },
);
const reopen = action(exportInput, async ({ orgSlug }) => {
  const result = await reopenOrganisation(await getCtx(orgSlug));
  revalidatePath(`/o/${orgSlug}`, "layout");
  return result;
});

/** `requestClosure` (owner): errors `VALIDATION_FAILED`, `FORBIDDEN`, `INVALID_TRANSITION`. */
export async function requestClosureAction(
  input: unknown,
): Promise<Result<{ closedAt: Date; purgeAfter: Date }>> {
  return close(input);
}

/** `reopenOrganisation` (owner): errors `INVALID_TRANSITION`, `FORBIDDEN`. */
export async function reopenOrganisationAction(
  input: unknown,
): Promise<Result<{ status: "trialing" | "active" | "read_only" }>> {
  return reopen(input);
}
