import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client";
import { inList } from "../db/in-list";
import { withTenant } from "../db/tenant";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { roleAllows } from "../identity/permissions";
import { AppError } from "../errors";
import { UUID, notFound, type BillingDeps } from "./common";
import { loadCoverage } from "./coverage";
import { listInvoices, type InvoiceSummary } from "./queries";

/*
 * Reads for the places charges are managed: a resident's Billing panel, the templates of the
 * settings page and the resident search of the ad-hoc invoice form. All `ledger.view` in the
 * caller's property scope; staff only.
 */

function staffOnly(ctx: AuthzCtx): void {
  if (authorize(ctx, "ledger.view") !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
}

function scopeOf(ctx: AuthzCtx, column: ReturnType<typeof sql>) {
  return ctx.propertyScope === "all" ? sql`true` : inList(sql`${column}::text`, ctx.propertyScope);
}

export interface TemplateView {
  id: string;
  propertyId: string;
  propertyName: string;
  name: string;
  kind: "fee" | "extra" | "discount" | "concession";
  monthlyPaise: number;
  archived: boolean;
}

/** Charge templates of the caller's properties, active first, by name. */
export async function listChargeTemplates(
  ctx: AuthzCtx,
  deps: BillingDeps = {},
): Promise<TemplateView[]> {
  staffOnly(ctx);
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{
        id: string;
        property_id: string;
        property_name: string;
        name: string;
        kind: TemplateView["kind"];
        monthly_paise: string;
        archived_at: string | null;
      }>(sql`
        select t.id, t.property_id, p.name as property_name, t.name, t.kind,
               t.monthly_paise::text, t.archived_at
          from charge_templates t
          join properties p on p.id = t.property_id and p.org_id = t.org_id
         where t.org_id = ${ctx.orgId} and ${scopeOf(ctx, sql`t.property_id`)}
         order by (t.archived_at is not null), lower(p.name), lower(t.name), t.id`);
      return rows.map((row) => ({
        id: row.id,
        propertyId: row.property_id,
        propertyName: row.property_name,
        name: row.name,
        kind: row.kind,
        monthlyPaise: Number(row.monthly_paise),
        archived: row.archived_at !== null,
      }));
    },
    deps.database ?? db(),
  );
}

export interface StayChargeView {
  id: string;
  kind: TemplateView["kind"];
  description: string;
  monthlyPaise: number;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface BillingStayView {
  stayId: string;
  propertyId: string;
  propertyName: string;
  bedLabel: string;
  /** An expected arrival: not checked in yet. */
  expected: boolean;
  monthlyRatePaise: number;
  /** The end of the days already invoiced, or null. */
  billedThrough: string | null;
  charges: StayChargeView[];
}

export interface ResidentBilling {
  stays: BillingStayView[];
  /** Active templates of the properties of those stays. */
  templates: TemplateView[];
  invoices: InvoiceSummary[];
  can: { configure: boolean };
}

export const residentBillingSchema = z.strictObject({ residentId: z.string().max(64) });

/**
 * A resident's Billing panel (`ledger.view`): the charges on their current stays (checked in or
 * expected), when each stay is invoiced up to, the templates they could attach and their latest
 * invoices. Stays outside the caller's property scope are left out.
 */
export async function getResidentBilling(
  ctx: AuthzCtx,
  rawInput: z.input<typeof residentBillingSchema>,
  deps: BillingDeps = {},
): Promise<ResidentBilling> {
  staffOnly(ctx);
  const input = residentBillingSchema.parse(rawInput);
  if (!UUID.test(input.residentId)) throw notFound();
  const stayList = await withTenant(
    ctx,
    async (tx) => {
      const { rows: found } = await tx.execute<{ id: string }>(
        sql`select id from residents where id = ${input.residentId} and org_id = ${ctx.orgId}`,
      );
      if (found.length === 0) throw notFound();
      const { rows } = await tx.execute<{
        id: string;
        property_id: string;
        property_name: string;
        room: string;
        bed: string;
        checked_in: boolean;
        rate: string;
      }>(sql`
        select s.id, s.property_id, p.name as property_name, r.number as room, b.code as bed,
               s.billing_start is not null as checked_in, s.monthly_rate_paise::text as rate
          from stays s
          join properties p on p.id = s.property_id and p.org_id = s.org_id
          join beds b on b.id = s.bed_id
          join rooms r on r.id = b.room_id
         where s.org_id = ${ctx.orgId} and s.resident_id = ${input.residentId}
           and s.kind = 'stay' and s.status = 'active' and ${scopeOf(ctx, sql`s.property_id`)}
         order by s.created_at, s.id`);
      const coverage = await loadCoverage(
        tx,
        ctx.orgId,
        rows.map((row) => row.id),
      );
      const chargeRows =
        rows.length === 0
          ? { rows: [] as never[] }
          : await tx.execute<{
              id: string;
              stay_id: string;
              kind: TemplateView["kind"];
              description: string;
              monthly_paise: string;
              effective_from: string;
              effective_to: string | null;
            }>(sql`
              select id, stay_id, kind, description, monthly_paise::text, effective_from::text,
                     effective_to::text
                from stay_charges
               where org_id = ${ctx.orgId} and ${inList(
                 sql`stay_id::text`,
                 rows.map((r) => r.id),
               )}
               order by created_at, id`);
      return rows.map((row): BillingStayView => ({
        stayId: row.id,
        propertyId: row.property_id,
        propertyName: row.property_name,
        bedLabel: `Room ${row.room}, bed ${row.bed}`,
        expected: !row.checked_in,
        monthlyRatePaise: Number(row.rate),
        billedThrough: coverage.get(row.id) ?? null,
        charges: chargeRows.rows
          .filter((charge) => charge.stay_id === row.id)
          .map((charge) => ({
            id: charge.id,
            kind: charge.kind,
            description: charge.description,
            monthlyPaise: Number(charge.monthly_paise),
            effectiveFrom: charge.effective_from,
            effectiveTo: charge.effective_to,
          })),
      }));
    },
    deps.database ?? db(),
  );
  const propertyIds = new Set(stayList.map((stay) => stay.propertyId));
  const templates = (await listChargeTemplates(ctx, deps)).filter(
    (template) => !template.archived && propertyIds.has(template.propertyId),
  );
  const invoices = (await listInvoices(ctx, { residentId: input.residentId }, deps)).invoices;
  return {
    stays: stayList,
    templates,
    invoices,
    can: { configure: roleAllows(ctx.role, "billing.configure") },
  };
}

export const searchResidentsSchema = z.strictObject({ q: z.string().trim().max(80).optional() });

export interface BillableResident {
  residentId: string;
  name: string;
  propertyId: string;
  propertyName: string;
}

/**
 * Residents who have or had a checked-in stay in the caller's properties (`billing.invoice`
 * picks one for an ad-hoc invoice), matched by name, 20 at most, with the property of the
 * stay.
 */
export async function searchBillableResidents(
  ctx: AuthzCtx,
  rawInput: z.input<typeof searchResidentsSchema> = {},
  deps: BillingDeps = {},
): Promise<BillableResident[]> {
  staffOnly(ctx);
  const input = searchResidentsSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{
        resident_id: string;
        full_name: string;
        property_id: string;
        property_name: string;
      }>(sql`
        select distinct on (r.id, s.property_id) r.id as resident_id, r.full_name, s.property_id,
               p.name as property_name
          from stays s
          join residents r on r.id = s.resident_id and r.org_id = s.org_id
          join properties p on p.id = s.property_id and p.org_id = s.org_id
         where s.org_id = ${ctx.orgId} and s.kind = 'stay' and s.status in ('active', 'ended')
           and s.billing_start is not null and ${scopeOf(ctx, sql`s.property_id`)}
           and (${input.q ?? null}::text is null
                or position(lower(${input.q ?? ""}) in lower(r.full_name)) > 0)
         order by r.id, s.property_id`);
      return rows
        .map((row) => ({
          residentId: row.resident_id,
          name: row.full_name,
          propertyId: row.property_id,
          propertyName: row.property_name,
        }))
        .sort(
          (a, b) => a.name.localeCompare(b.name) || a.propertyName.localeCompare(b.propertyName),
        )
        .slice(0, 20);
    },
    deps.database ?? db(),
  );
}
