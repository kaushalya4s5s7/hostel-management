import "server-only";
import { eq, sql, type SQL } from "drizzle-orm";
import { announcements } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { notFound, UUID } from "./common";

/*
 * Who may see an announcement: `announcement.view` (or `.publish` for the write actions) and a
 * property scope that covers every property of it.
 */

export type AnnouncementRow = typeof announcements.$inferSelect;

/**
 * A scoped viewer sees an announcement only when all its properties are in their scope: the
 * delivery log would show recipients outside it (spec F13.1).
 */
export function visibleTo(ctx: AuthzCtx, alias = "a"): SQL {
  if (ctx.propertyScope === "all") return sql`true`;
  const a = sql.raw(alias);
  if (ctx.propertyScope.length === 0) return sql`false`;
  const scope = sql.join(
    ctx.propertyScope.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  return sql`not exists (select 1 from announcement_properties ap
                          where ap.org_id = ${a}.org_id and ap.announcement_id = ${a}.id
                            and ap.property_id not in (${scope}))`;
}

/**
 * Loads one announcement the caller may see inside the tenant transaction: another
 * organisation's, an unknown one and one with a property outside the viewer's scope are all
 * `NOT_FOUND` (RLS, `org_id` and the scope filter agree).
 */
export async function loadAnnouncement(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: "announcement.view" | "announcement.publish",
  announcementId: string,
): Promise<AnnouncementRow> {
  authorize(ctx, permission);
  if (!UUID.test(announcementId)) throw notFound();
  const { rows } = await tx.execute<{ id: string }>(
    sql`select a.id from announcements a
         where a.id = ${announcementId}::uuid and a.org_id = ${ctx.orgId}::uuid
           and ${visibleTo(ctx)}`,
  );
  if (!rows[0]) throw notFound();
  const [row] = await tx.select().from(announcements).where(eq(announcements.id, announcementId));
  if (!row) throw notFound();
  return row;
}
