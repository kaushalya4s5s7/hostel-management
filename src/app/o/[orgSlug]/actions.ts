"use server";

import { z } from "zod";
import type { OrgRole } from "@/lib/roles";
import { action, type Result } from "@/server/errors";
import { getCtx, switchActiveRole, switchActiveRoleSchema } from "@/server/identity";

/*
 * The management shell's own action (doc 03 §3.3): any member may switch between their own
 * roles in this organisation (AC13); the service answers NOT_FOUND for anything else.
 */

const switchRole = action(
  switchActiveRoleSchema.extend({ orgSlug: z.string().max(64) }),
  async ({ orgSlug, ...input }) => switchActiveRole(await getCtx(orgSlug), input),
);

/** `switchActiveRole`: this session acts in the chosen role from its next request. */
export async function switchActiveRoleAction(input: unknown): Promise<Result<{ role: OrgRole }>> {
  return switchRole(input);
}
