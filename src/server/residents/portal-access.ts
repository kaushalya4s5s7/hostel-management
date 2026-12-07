import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "../db/client";
import { properties } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import type { ResidentDeps } from "./common";

/*
 * What the portal shows a resident whose access has ended (F15.2, ADR-029): the property of
 * their last stay. No `authorize()` here: an ended resident is refused everything else, and this
 * read is the one thing the access-ended page needs. The property id comes from the server-built
 * portal context, never from the request.
 */

export interface LastProperty {
  name: string;
  address: string;
}

export async function lastStayProperty(
  ctx: AuthzCtx & { portalPropertyId?: string },
  deps: ResidentDeps = {},
): Promise<LastProperty | null> {
  if (!ctx.portalPropertyId) return null;
  const propertyId = ctx.portalPropertyId;
  const [row] = await withTenant(
    ctx,
    (tx) =>
      tx
        .select({ name: properties.name, address: properties.address })
        .from(properties)
        .where(and(eq(properties.id, propertyId), eq(properties.orgId, ctx.orgId))),
    deps.database ?? db(),
  );
  return row ?? null;
}
