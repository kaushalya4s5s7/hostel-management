import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { systemClock } from "../adapters/clock";
import { db } from "../db/client";
import { beds, properties, residents, rooms, stays } from "../db/schema";
import { withTenant } from "../db/tenant";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { roleAllows } from "../identity/permissions";
import { forbidden, idField, notFound, UUID, type SettlementDeps } from "./common";
import { noticeForStay, type NoticeView } from "./notices";

export const stayCheckoutSchema = z.strictObject({ stayId: idField });

export interface StayCheckoutView {
  stayId: string;
  residentId: string;
  residentName: string;
  propertyName: string;
  room: string;
  bed: string;
  status: "active" | "ended" | "cancelled" | "expired";
  checkedIn: boolean;
  startDate: string;
  /** The exit date once the stay has ended. */
  endDate: string | null;
  exitedAt: Date | null;
  keysReturned: boolean | null;
  /** "Today" in the property's time zone, for the exit date picker. */
  today: string;
  notice: NoticeView | null;
  /** The credit and final invoices the exit wrote: only for a role with `ledger.view`. */
  invoices: { id: string; number: string; kind: string; totalPaise: number }[];
}

/**
 * `stayCheckout` (`checkout.view`, staff in scope): what the stay's checkout page shows. Another
 * organisation's or an out-of-scope stay → `NOT_FOUND`.
 */
export async function stayCheckout(
  ctx: AuthzCtx,
  rawInput: z.input<typeof stayCheckoutSchema>,
  deps: SettlementDeps = {},
): Promise<StayCheckoutView> {
  const { stayId } = stayCheckoutSchema.parse(rawInput);
  if (authorize(ctx, "checkout.view") !== "all") throw forbidden();
  if (!UUID.test(stayId)) throw notFound();
  const clock = deps.clock ?? systemClock;
  const notice = await noticeForStay(ctx, { stayId }, deps);
  return withTenant(
    ctx,
    async (tx): Promise<StayCheckoutView> => {
      const [row] = await tx
        .select({
          stay: stays,
          residentName: residents.fullName,
          propertyName: properties.name,
          timezone: properties.timezone,
          room: rooms.number,
          bed: beds.code,
        })
        .from(stays)
        .innerJoin(residents, eq(residents.id, stays.residentId))
        .innerJoin(properties, eq(properties.id, stays.propertyId))
        .innerJoin(beds, eq(beds.id, stays.bedId))
        .innerJoin(rooms, eq(rooms.id, beds.roomId))
        .where(and(eq(stays.id, stayId), eq(stays.orgId, ctx.orgId)));
      if (!row || row.stay.kind !== "stay") throw notFound();
      authorize(ctx, "checkout.view", { orgId: ctx.orgId, propertyId: row.stay.propertyId });
      const bounds = /^[[(](\d{4}-\d{2}-\d{2}),(\d{4}-\d{2}-\d{2})?[)\]]$/.exec(row.stay.period);
      let invoices: StayCheckoutView["invoices"] = [];
      if (row.stay.exitedAt && roleAllows(ctx.role, "ledger.view")) {
        const found = await tx.execute<{ id: string; number: string; kind: string; total: string }>(
          sql`select i.id, i.number, i.kind, i.total_paise::text as total
                from invoices i
               where i.org_id = ${ctx.orgId}
                 and i.id::text in (
                   select a.entity_id from audit_log a
                    where a.org_id = ${ctx.orgId}
                      and a.action in ('invoice.issued', 'invoice.credited')
                      and a.request_id is not null
                      and a.request_id = (
                        select x.request_id from audit_log x
                         where x.org_id = ${ctx.orgId} and x.action = 'stay.exited'
                           and x.entity_id = ${stayId}))
               order by i.number`,
        );
        invoices = found.rows.map((r) => ({
          id: r.id,
          number: r.number,
          kind: r.kind,
          totalPaise: Number(r.total),
        }));
      }
      return {
        stayId,
        residentId: row.stay.residentId,
        residentName: row.residentName,
        propertyName: row.propertyName,
        room: row.room,
        bed: row.bed,
        status: row.stay.status,
        checkedIn: row.stay.checkedInAt !== null,
        startDate: bounds?.[1] ?? "",
        endDate: bounds?.[2] ?? null,
        exitedAt: row.stay.exitedAt,
        keysReturned: row.stay.keysReturned,
        today: propertyDate(clock.now(), row.timezone),
        notice,
        invoices,
      };
    },
    deps.database ?? db(),
  );
}
