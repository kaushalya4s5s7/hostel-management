import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client";
import { properties, stays } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import { idField, loadResidentOwnOrStaff, type ResidentDeps } from "./common";

/*
 * The office's contacts for the resident portal (resident-portal-02, [added] A142): the property
 * the resident lives in, else their preferred property, else (a former resident) the property of
 * their last stay. `resident.view` ◐ own, so another resident's id is `NOT_FOUND`.
 */

export const ownContactsSchema = z.strictObject({ residentId: idField });

export interface PropertyContacts {
  propertyName: string;
  address: string;
  officePhone: string | null;
  emergencyPhone: string | null;
  officeEmail: string | null;
  officeHours: string | null;
}

export const CONTACT_COLUMNS = {
  propertyName: properties.name,
  address: properties.address,
  officePhone: properties.officePhone,
  emergencyPhone: properties.emergencyPhone,
  officeEmail: properties.officeEmail,
  officeHours: properties.officeHours,
};

export async function ownPropertyContacts(
  ctx: AuthzCtx,
  rawInput: z.input<typeof ownContactsSchema>,
  deps: ResidentDeps = {},
): Promise<PropertyContacts | null> {
  const { residentId } = ownContactsSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const resident = await loadResidentOwnOrStaff(tx, ctx, "resident.view", residentId);
      const [active] = await tx
        .select({ propertyId: stays.propertyId })
        .from(stays)
        .where(
          and(
            eq(stays.orgId, ctx.orgId),
            eq(stays.residentId, resident.id),
            eq(stays.kind, "stay"),
            eq(stays.status, "active"),
          ),
        )
        .orderBy(desc(stays.createdAt))
        .limit(1);
      let propertyId = active?.propertyId ?? resident.preferredPropertyId;
      if (!propertyId) {
        const [last] = await tx
          .select({ propertyId: stays.propertyId })
          .from(stays)
          .where(
            and(
              eq(stays.orgId, ctx.orgId),
              eq(stays.residentId, resident.id),
              eq(stays.kind, "stay"),
              eq(stays.status, "ended"),
            ),
          )
          .orderBy(desc(stays.createdAt))
          .limit(1);
        propertyId = last?.propertyId ?? null;
      }
      if (!propertyId) return null;
      const [row] = await tx
        .select(CONTACT_COLUMNS)
        .from(properties)
        .where(and(eq(properties.id, propertyId), eq(properties.orgId, ctx.orgId)));
      return row ?? null;
    },
    deps.database ?? db(),
  );
}
