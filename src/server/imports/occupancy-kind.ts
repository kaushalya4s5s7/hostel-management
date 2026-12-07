import "server-only";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { parseDate, parseRupees } from "@/lib/imports/values";
import { propertyDate } from "@/lib/dates";
import { normalizePhone } from "@/lib/residents";
import { placeImportedStay } from "../allocation/import";
import { PAISE_MAX } from "../billing/common";
import { issueStayDeposit } from "../billing/opening";
import { inList } from "../db/in-list";
import { BILLING_CYCLE_VALUES, beds, properties, residents } from "../db/schema";
import { AppError } from "../errors";
import { bedAllocatable } from "../inventory/conditions";
import { recordPaymentInTx } from "../payments/record";
import type { RowError } from "./common";
import {
  cellOf,
  type CommitContext,
  type KindHandler,
  type StagedRow,
  type ValidateContext,
  type Verdict,
} from "./kinds";

/*
 * Kind `occupancy` (F5, part 2): residents already living in a bed at the cutover. A row finds
 * its resident by phone and its bed by code in the batch's property; the commit places an active,
 * checked-in stay (moved-in date as check-in, billing from the later of cutover and moved-in)
 * and, when a deposit is already held, issues the stay's deposit invoice and records an opening
 * payment against it (method `opening_balance`, no notice). Control total: the deposits held.
 */

export interface OccupancyNorm extends Record<string, unknown> {
  residentId: string;
  bedId: string;
  movedIn: string;
  monthlyRatePaise: number;
  billingCycle: (typeof BILLING_CYCLE_VALUES)[number];
  depositAgreedPaise: number;
  depositPaidPaise: number;
}

const err = (field: string | null, code: string, message: string): RowError => ({
  field,
  code,
  message,
});

interface Parsed {
  phone: string;
  bedCode: string;
  movedIn: string;
  monthlyRatePaise: number;
  billingCycle: (typeof BILLING_CYCLE_VALUES)[number];
  agreed: number;
  paid: number;
}

function rupees(
  cell: string,
  field: string,
  errors: RowError[],
  options: { required: boolean },
): number {
  if (cell === "") {
    if (options.required) errors.push(err(field, "REQUIRED", "Enter an amount in rupees."));
    return 0;
  }
  const paise = parseRupees(cell);
  if (paise === null) {
    errors.push(err(field, "INVALID_FORMAT", "Enter rupees with at most 2 decimals."));
    return 0;
  }
  if (paise < 0 || paise > PAISE_MAX) {
    errors.push(err(field, "OUT_OF_RANGE", "The amount can't be negative or above ₹1,000 crore."));
    return 0;
  }
  return paise;
}

function judge(
  vc: Pick<ValidateContext, "headerOf" | "batch">,
  row: StagedRow,
): { parsed: Parsed } | { errors: RowError[] } {
  const errors: RowError[] = [];
  const cell = (field: string) => cellOf(vc, row, field);
  const phoneText = cell("residentPhone");
  const phone = phoneText === "" ? null : normalizePhone(phoneText);
  if (!phone) {
    errors.push(
      err(
        "residentPhone",
        phoneText === "" ? "REQUIRED" : "INVALID_FORMAT",
        "Enter the resident's phone number like 98765 43210.",
      ),
    );
  }
  const bedCode = cell("bedCode");
  if (bedCode === "") errors.push(err("bedCode", "REQUIRED", "Enter the bed code."));
  let movedIn = "";
  const movedText = cell("movedInDate");
  if (movedText === "") errors.push(err("movedInDate", "REQUIRED", "Enter the moved-in date."));
  else {
    const parsed = parseDate(movedText);
    if (!parsed) {
      errors.push(err("movedInDate", "INVALID_FORMAT", "Use a date like 2026-06-10."));
    } else if (vc.batch.cutoverDate && parsed > vc.batch.cutoverDate) {
      errors.push(
        err("movedInDate", "OUT_OF_RANGE", "The moved-in date can't be after the cutover date."),
      );
    } else movedIn = parsed;
  }
  const rate = rupees(cell("monthlyRate"), "monthlyRate", errors, { required: true });
  const cycleText = cell("billingCycle").toLowerCase();
  const cycle = (cycleText === "" ? "monthly" : cycleText) as Parsed["billingCycle"];
  if (!BILLING_CYCLE_VALUES.includes(cycle)) {
    errors.push(
      err("billingCycle", "INVALID_FORMAT", "Use monthly, quarterly, semester or annual."),
    );
  }
  const agreed = rupees(cell("depositAgreed"), "depositAgreed", errors, { required: false });
  const paid = rupees(cell("depositPaid"), "depositPaid", errors, { required: false });
  if (errors.length === 0 && paid > agreed) {
    errors.push(
      err(
        "depositPaid",
        "DEPOSIT_ABOVE_AGREED",
        "The deposit paid can't be above the deposit agreed.",
      ),
    );
  }
  if (errors.length > 0) return { errors };
  return {
    parsed: {
      phone: phone!,
      bedCode,
      movedIn,
      monthlyRatePaise: rate,
      billingCycle: cycle,
      agreed,
      paid,
    },
  };
}

export const occupancyKind: KindHandler = {
  async validateChunk(vc, rows): Promise<Verdict[]> {
    const judged = rows.map((row) => ({ row, result: judge(vc, row) }));
    const ok = judged.flatMap((j) =>
      "parsed" in j.result ? [{ row: j.row, p: j.result.parsed }] : [],
    );
    const phones = [...new Set(ok.map((r) => r.p.phone))];
    const codes = [...new Set(ok.map((r) => r.p.bedCode))];
    const scope = vc.scope;
    const people =
      phones.length === 0
        ? []
        : await vc.tx
            .select({ id: residents.id, phone: residents.phoneE164 })
            .from(residents)
            .where(
              and(
                eq(residents.orgId, vc.batch.orgId),
                inArray(residents.phoneE164, phones),
                scope === "all"
                  ? undefined
                  : or(
                      isNull(residents.preferredPropertyId),
                      scope.length > 0
                        ? inArray(residents.preferredPropertyId, [...scope])
                        : undefined,
                    ),
              ),
            );
    const bedRows =
      codes.length === 0
        ? []
        : await vc.tx
            .select({ id: beds.id, code: beds.code })
            .from(beds)
            .where(
              and(
                eq(beds.orgId, vc.batch.orgId),
                eq(beds.propertyId, vc.batch.propertyId),
                inArray(beds.code, codes),
              ),
            );
    const busyBeds = new Set(
      bedRows.length === 0
        ? []
        : (
            await vc.tx.execute<{ bed_id: string }>(sql`
              select bed_id from stays
               where org_id = ${vc.batch.orgId}::uuid and status = 'active'
                 and (kind = 'stay' or hold_expires_at > ${vc.now.toISOString()}::timestamptz)
                 and ${inList(
                   sql`bed_id::text`,
                   bedRows.map((b) => b.id),
                 )}`)
          ).rows.map((r) => r.bed_id),
    );
    const housed = new Set(
      people.length === 0
        ? []
        : (
            await vc.tx.execute<{ resident_id: string }>(sql`
              select resident_id from stays
               where org_id = ${vc.batch.orgId}::uuid and kind = 'stay' and status = 'active'
                 and ${inList(
                   sql`resident_id::text`,
                   people.map((p) => p.id),
                 )}`)
          ).rows.map((r) => r.resident_id),
    );
    const lowest = ok.length > 0 ? Math.min(...ok.map((r) => r.row.rowNumber)) : 0;
    const earlier = new Map<string, number>(
      (
        await vc.tx.execute<{ row_number: number; key: string }>(sql`
          select row_number, k as key from import_rows,
                 lateral (values ('r:' || (norm->>'residentId')), ('b:' || (norm->>'bedId'))) v(k)
           where batch_id = ${vc.batch.id}::uuid and row_number < ${lowest}
             and outcome = 'valid' and norm is not null
           order by row_number desc`)
      ).rows.map((r): [string, number] => [r.key, r.row_number]),
    );

    const verdicts = new Map<string, Verdict>();
    const seen = new Map<string, number>();
    for (const { row, p } of ok) {
      const invalid = (error: RowError): Verdict => ({
        id: row.id,
        outcome: "invalid",
        errors: [error],
        norm: null,
      });
      const resident = people.find((x) => x.phone === p.phone);
      const bed = bedRows.find((b) => b.code === p.bedCode);
      if (!resident) {
        verdicts.set(
          row.id,
          invalid(err("residentPhone", "RESIDENT_NOT_FOUND", "No resident here has this phone.")),
        );
        continue;
      }
      if (!bed) {
        verdicts.set(
          row.id,
          invalid(err("bedCode", "BED_NOT_FOUND", "This property has no bed with this code.")),
        );
        continue;
      }
      const dupe = seen.get(`r:${resident.id}`) ?? earlier.get(`r:${resident.id}`);
      const dupeBed = seen.get(`b:${bed.id}`) ?? earlier.get(`b:${bed.id}`);
      if (dupe !== undefined || dupeBed !== undefined) {
        verdicts.set(
          row.id,
          invalid(
            err(
              dupe !== undefined ? "residentPhone" : "bedCode",
              "DUPLICATE_IN_FILE",
              `This ${dupe !== undefined ? "resident" : "bed"} is also in row ${dupe ?? dupeBed}.`,
            ),
          ),
        );
        continue;
      }
      if (housed.has(resident.id)) {
        verdicts.set(
          row.id,
          invalid(err("residentPhone", "RESIDENT_HAS_STAY", "This resident already has a bed.")),
        );
        continue;
      }
      if (busyBeds.has(bed.id) || !(await bedAllocatable(vc.tx, bed.id))) {
        verdicts.set(
          row.id,
          invalid(err("bedCode", "BED_NOT_ALLOCATABLE", "This bed isn't ready or isn't vacant.")),
        );
        continue;
      }
      seen.set(`r:${resident.id}`, row.rowNumber);
      seen.set(`b:${bed.id}`, row.rowNumber);
      const norm: OccupancyNorm = {
        residentId: resident.id,
        bedId: bed.id,
        movedIn: p.movedIn,
        monthlyRatePaise: p.monthlyRatePaise,
        billingCycle: p.billingCycle,
        depositAgreedPaise: p.agreed,
        depositPaidPaise: p.paid,
      };
      verdicts.set(row.id, { id: row.id, outcome: "valid", errors: [], norm });
    }
    return judged.map(({ row, result }) =>
      "errors" in result
        ? { id: row.id, outcome: "invalid" as const, errors: result.errors, norm: null }
        : verdicts.get(row.id)!,
    );
  },

  async finishValidation(tx, batch) {
    if (!batch.cutoverDate) {
      return { blockingError: "CUTOVER_REQUIRED" };
    }
    const { rows } = await tx.execute<{ n: number; total: string }>(sql`
      select count(*)::int as n, coalesce(sum((norm->>'depositPaidPaise')::bigint), 0)::text as total
        from import_rows where batch_id = ${batch.id}::uuid and outcome = 'valid'`);
    return { control: { count: rows[0]?.n ?? 0, totalPaise: Number(rows[0]?.total ?? 0) } };
  },

  async commitRow(cc: CommitContext, row: StagedRow): Promise<string> {
    const norm = row.norm as OccupancyNorm;
    const { batch } = cc;
    if (!batch.cutoverDate) {
      throw new AppError("VALIDATION_FAILED", "The batch has no cutover date.");
    }
    const [property] = await cc.tx
      .select({ timezone: properties.timezone })
      .from(properties)
      .where(and(eq(properties.id, batch.propertyId), eq(properties.orgId, batch.orgId)));
    const today = propertyDate(cc.now, property?.timezone ?? "Asia/Kolkata");
    const billingStart = norm.movedIn > batch.cutoverDate ? norm.movedIn : batch.cutoverDate;
    const { stayId } = await placeImportedStay(cc.tx, {
      orgId: batch.orgId,
      propertyId: batch.propertyId,
      residentId: norm.residentId,
      bedId: norm.bedId,
      movedIn: norm.movedIn,
      billingStart,
      monthlyRatePaise: norm.monthlyRatePaise,
      depositPaise: norm.depositAgreedPaise,
      billingCycle: norm.billingCycle,
      actor: cc.actor,
      importBatchId: batch.id,
      now: cc.now,
    });
    if (norm.depositPaidPaise > 0) {
      const issued = await issueStayDeposit(cc.tx, {
        orgId: batch.orgId,
        propertyId: batch.propertyId,
        residentId: norm.residentId,
        stayId,
        amountPaise: norm.depositAgreedPaise,
        issueDate: today,
        dueDate: batch.cutoverDate,
        actor: { userId: cc.actor.userId, role: cc.actor.role as never },
        importBatchId: batch.id,
      });
      await recordPaymentInTx(
        cc.tx,
        { system: true, orgId: batch.orgId },
        {
          residentId: norm.residentId,
          propertyId: batch.propertyId,
          amountPaise: norm.depositPaidPaise,
          method: "opening_balance",
          receivedOn: batch.cutoverDate < today ? batch.cutoverDate : today,
          reference: `import:${batch.id}`,
          note: `Deposit already held, as of ${batch.cutoverDate}; source: ${batch.source ?? "import"}`,
          invoiceIds: [issued.id],
          idempotencyKey: `import-${row.id}`,
        },
        cc.now,
      );
    }
    return stayId;
  },
};
