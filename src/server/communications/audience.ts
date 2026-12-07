import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { ORG_ROLES } from "@/lib/roles";
import { db } from "../db/client";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { loadProperty } from "../inventory/common";
import { idField, notFound, UUID, type CommunicationsDeps } from "./common";
import {
  audienceSql,
  countAudience,
  RESIDENT_PROPERTY,
  RESIDENT_STATUSES,
  type AudienceInput,
} from "./audience-sql";
import { wantsEmailSql } from "./wants-email";

/*
 * The audience of an announcement (spec F13.1, A90), resolved inside the publish transaction:
 * staff by role and property-scope overlap, residents by portal account, status and property,
 * one row per distinct user. Everything runs on `tx`.
 */

export const audienceSchema = z.strictObject({
  propertyIds: z
    .array(idField, { error: "Choose at least one property." })
    .min(1, "Choose at least one property.")
    .max(200)
    .refine((ids) => new Set(ids).size === ids.length, "Choose each property once."),
  roles: z
    .array(z.enum(ORG_ROLES, { error: "Choose a valid role." }), {
      error: "Choose at least one role.",
    })
    .min(1, "Choose at least one role.")
    .refine((roles) => new Set(roles).size === roles.length, "Choose each role once."),
});
export type { AudienceInput } from "./audience-sql";

/** The preview also needs to know whether it is urgent: urgent email reaches everyone. */
export const previewAudienceSchema = audienceSchema.extend({ urgent: z.boolean().default(false) });

export interface AudiencePreview {
  staff: number;
  residents: number;
  total: number;
  /** Residents of the chosen properties without a portal account: they receive nothing. */
  withoutPortal: number;
  /** How many of the total will also get an email. */
  emails: number;
}

/**
 * Loads the chosen properties for the publisher: another organisation's or an out-of-scope id
 * is `NOT_FOUND`, an archived one `VALIDATION_FAILED` on `propertyIds`.
 */
export async function loadAudienceProperties(
  tx: Transaction,
  ctx: AuthzCtx,
  propertyIds: readonly string[],
): Promise<void> {
  for (const id of propertyIds) {
    if (!UUID.test(id)) throw notFound();
    const property = await loadProperty(tx, ctx, "announcement.publish", id);
    if (property.status === "archived") {
      throw new AppError("VALIDATION_FAILED", "An archived property can't be chosen.", {
        propertyIds: ["An archived property can't be chosen."],
      });
    }
  }
}

/** How many recipients will also get an email: everyone for an urgent one, else those who want it. */
export async function countEmails(
  tx: Transaction,
  orgId: string,
  input: AudienceInput & { urgent: boolean },
): Promise<number> {
  const kind = input.urgent ? "announcement_urgent" : "announcement";
  const { rows } = await tx.execute<{ n: number }>(
    sql`select count(*)::int as n
          from (${audienceSql(orgId, input.propertyIds, input.roles)}) a
         where ${wantsEmailSql(orgId, sql`a.user_id`, sql`${kind}`)}`,
  );
  return rows[0]?.n ?? 0;
}

/** Residents of the chosen properties who have no portal account (nothing can reach them). */
export async function countWithoutPortal(
  tx: Transaction,
  orgId: string,
  input: AudienceInput,
): Promise<number> {
  if (!input.roles.includes("resident")) return 0;
  const properties = sql.join(
    input.propertyIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const { rows } = await tx.execute<{ n: number }>(
    sql`select count(*)::int as n from residents r
         where r.org_id = ${orgId}::uuid and r.user_id is null
           and r.status in ${RESIDENT_STATUSES}
           and ${RESIDENT_PROPERTY} in (${properties})`,
  );
  return rows[0]?.n ?? 0;
}

/**
 * `previewAudience` (`announcement.publish`): the counts the publish form shows live, from the
 * same query the publish uses. A property outside the caller's scope is `NOT_FOUND`.
 */
export async function previewAudience(
  ctx: AuthzCtx,
  rawInput: z.input<typeof previewAudienceSchema>,
  deps: CommunicationsDeps = {},
): Promise<AudiencePreview> {
  const input = previewAudienceSchema.parse(rawInput);
  authorize(ctx, "announcement.publish");
  return withTenant(
    ctx,
    async (tx) => {
      await loadAudienceProperties(tx, ctx, input.propertyIds);
      const counts = await countAudience(tx, ctx.orgId, input);
      return {
        staff: counts.staff,
        residents: counts.residents,
        total: counts.total,
        withoutPortal: await countWithoutPortal(tx, ctx.orgId, input),
        emails: await countEmails(tx, ctx.orgId, input),
      };
    },
    deps.database ?? db(),
  );
}
