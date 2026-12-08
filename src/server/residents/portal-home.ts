import "server-only";
import { sql } from "drizzle-orm";
import type { NotificationKind } from "@/lib/notifications";
import { db } from "../db/client";
import { withTenant } from "../db/tenant";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { notFound, type ResidentDeps } from "./common";

/*
 * Everything the resident's Home shows, in one tenant transaction with bounded queries (spec
 * Non-functional: no N+1): the own resident, their current or last stay, the open complaints and
 * the latest three announcements. `resident.view` and `ticket.view` are reads ◐ own, so a
 * read-only organisation still answers. Nothing here selects another resident's columns.
 */

export const ANNOUNCEMENT_LIMIT = 3;
const ANNOUNCEMENT_KINDS = ["announcement", "announcement_urgent"] as const;

export interface PortalHome {
  /** Null when the membership has no linked resident record yet. */
  resident: {
    id: string;
    onboardingStatus: "not_invited" | "invited" | "in_progress" | "submitted";
    stepsDone: number;
  } | null;
  stay: {
    phase: "expected" | "checked_in" | "ended";
    propertyName: string;
    roomNumber: string;
    bedCode: string;
    startDate: string;
    /** Exclusive end of an ended stay. */
    endDate: string | null;
    monthlyRatePaise: number;
    billingCycle: "monthly" | "quarterly" | "semester" | "annual";
  } | null;
  complaints: {
    open: number;
    newest: { id: string; title: string; status: string } | null;
  };
  announcements: {
    id: string;
    title: string;
    urgent: boolean;
    createdAt: Date;
    read: boolean;
  }[];
}

export async function getPortalHome(ctx: AuthzCtx, deps: ResidentDeps = {}): Promise<PortalHome> {
  authorize(ctx, "resident.view");
  authorize(ctx, "ticket.view");
  if (ctx.role !== "resident") throw notFound();
  return withTenant(
    ctx,
    async (tx) => {
      const { rows: residentRows } = await tx.execute<{
        id: string;
        onboarding_status: NonNullable<PortalHome["resident"]>["onboardingStatus"];
        onboarding_step: number;
      }>(
        sql`select id, onboarding_status, onboarding_step from residents
             where org_id = ${ctx.orgId}::uuid and user_id = ${ctx.userId} limit 1`,
      );
      const resident = residentRows[0];

      const announcements = await tx.execute<{
        id: string;
        title: string;
        kind: NotificationKind;
        created_at: string;
        read: boolean;
      }>(
        sql`select n.id, n.title, n.kind, n.created_at::text, (n.read_at is not null) as read
              from notifications n
             where n.org_id = ${ctx.orgId}::uuid and n.user_id = ${ctx.userId}
               and n.kind in (${sql.join(
                 ANNOUNCEMENT_KINDS.map((kind) => sql`${kind}`),
                 sql`, `,
               )})
             order by n.created_at desc, n.id desc
             limit ${ANNOUNCEMENT_LIMIT}`,
      );
      const announcementItems = announcements.rows.map((row) => ({
        id: row.id,
        title: row.title,
        urgent: row.kind === "announcement_urgent",
        createdAt: new Date(row.created_at),
        read: row.read,
      }));
      if (!resident) {
        return {
          resident: null,
          stay: null,
          complaints: { open: 0, newest: null },
          announcements: announcementItems,
        };
      }

      const { rows: stayRows } = await tx.execute<{
        status: "active" | "ended";
        checked_in: boolean;
        property_name: string;
        room_number: string;
        bed_code: string;
        start_date: string;
        end_date: string | null;
        monthly_rate_paise: string;
        billing_cycle: NonNullable<PortalHome["stay"]>["billingCycle"];
      }>(
        sql`select s.status, (s.checked_in_at is not null) as checked_in, p.name as property_name,
                   r.number as room_number, b.code as bed_code, lower(s.period)::text as start_date,
                   upper(s.period)::text as end_date, s.monthly_rate_paise::text,
                   s.billing_cycle
              from stays s
              join beds b on b.id = s.bed_id
              join rooms r on r.id = b.room_id
              join properties p on p.id = s.property_id and p.org_id = s.org_id
             where s.org_id = ${ctx.orgId}::uuid and s.resident_id = ${resident.id}::uuid
               and s.kind = 'stay' and s.status in ('active', 'ended')
             order by (s.status = 'active') desc, (s.checked_in_at is not null) desc,
                      coalesce(upper(s.period), 'infinity'::date) desc, s.created_at desc
             limit 1`,
      );
      const stayRow = stayRows[0];

      const { rows: complaintRows } = await tx.execute<{
        id: string;
        title: string;
        status: string;
        open: number;
      }>(
        sql`select t.id, t.title, t.status,
                   (select count(*)::int from tickets c
                     where c.org_id = ${ctx.orgId}::uuid and c.resident_id = ${resident.id}::uuid
                       and c.status in ('open', 'assigned', 'in_progress', 'reopened')) as open
              from tickets t
             where t.org_id = ${ctx.orgId}::uuid and t.resident_id = ${resident.id}::uuid
             order by t.created_at desc, t.id desc
             limit 1`,
      );
      const newest = complaintRows[0];

      return {
        resident: {
          id: resident.id,
          onboardingStatus: resident.onboarding_status,
          stepsDone: resident.onboarding_step,
        },
        stay: stayRow
          ? {
              phase:
                stayRow.status === "ended"
                  ? ("ended" as const)
                  : stayRow.checked_in
                    ? ("checked_in" as const)
                    : ("expected" as const),
              propertyName: stayRow.property_name,
              roomNumber: stayRow.room_number,
              bedCode: stayRow.bed_code,
              startDate: stayRow.start_date,
              endDate: stayRow.end_date,
              monthlyRatePaise: Number(stayRow.monthly_rate_paise),
              billingCycle: stayRow.billing_cycle,
            }
          : null,
        complaints: {
          open: newest?.open ?? 0,
          newest: newest ? { id: newest.id, title: newest.title, status: newest.status } : null,
        },
        announcements: announcementItems,
      };
    },
    deps.database ?? db(),
  );
}
