import "server-only";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { parseDate, parseRupees } from "@/lib/imports/values";
import { propertyDate } from "@/lib/dates";
import { normalizePhone } from "@/lib/residents";
import { issueOpeningBalance } from "../billing/opening";
import { recordPaymentInTx } from "../payments/record";
import { PAISE_MAX } from "../billing/common";
import { inList } from "../db/in-list";
import { properties, residents } from "../db/schema";
import { AppError } from "../errors";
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
 * Kind `opening_balances` (F5.4): the dues a resident carries over. A row finds its resident by
 * phone (else email) in this organisation and the caller's scope, with an amount above 0. The
 * commit issues an `opening_balance` invoice through billing's own writer. Count and total of the
 * valid rows are the control totals the person confirms before the commit.
 */

export interface OpeningNorm extends Record<string, unknown> {
  residentId: string;
  amountPaise: number;
  dueDate: string;
  note: string | null;
}

const err = (field: string | null, code: string, message: string): RowError => ({
  field,
  code,
  message,
});
const emailSchema = z.email();

interface Parsed {
  phone: string | null;
  email: string | null;
  amountPaise: number;
  dueDate: string;
  note: string | null;
}

function judge(
  vc: Pick<ValidateContext, "headerOf" | "batch">,
  row: StagedRow,
): { parsed: Parsed } | { errors: RowError[] } {
  const errors: RowError[] = [];
  const cell = (field: string) => cellOf(vc, row, field);
  let phone: string | null = null;
  let email: string | null = null;
  const phoneText = cell("residentPhone");
  const emailText = cell("residentEmail").toLowerCase();
  if (phoneText !== "") {
    phone = normalizePhone(phoneText);
    if (!phone)
      errors.push(err("residentPhone", "INVALID_FORMAT", "Enter a phone number like 98765 43210."));
  } else if (emailText !== "") {
    if (emailSchema.safeParse(emailText).success && emailText.length <= 254) email = emailText;
    else
      errors.push(
        err("residentEmail", "INVALID_FORMAT", "Enter an email address like name@example.com."),
      );
  } else {
    errors.push(err("residentPhone", "REQUIRED", "Enter the resident's phone number (or email)."));
  }
  let amountPaise = 0;
  const amountText = cell("amountDue");
  if (amountText === "") errors.push(err("amountDue", "REQUIRED", "Enter the amount due."));
  else {
    const paise = parseRupees(amountText);
    if (paise === null) {
      errors.push(err("amountDue", "INVALID_FORMAT", "Enter rupees with at most 2 decimals."));
    } else if (paise === 0 || Math.abs(paise) > PAISE_MAX) {
      errors.push(
        err(
          "amountDue",
          "OUT_OF_RANGE",
          "The amount can't be ₹0 or above ₹1,000 crore. A negative amount is an advance credit.",
        ),
      );
    } else amountPaise = paise;
  }
  let dueDate = vc.batch.cutoverDate ?? "";
  const dueText = cell("dueDate");
  if (dueText !== "") {
    const parsed = parseDate(dueText);
    if (parsed) dueDate = parsed;
    else errors.push(err("dueDate", "INVALID_FORMAT", "Use a date like 2027-01-10 or 10/01/2027."));
  }
  const note = cell("note");
  if (note.length > 200) errors.push(err("note", "TOO_LONG", "Use at most 200 characters."));
  if (errors.length > 0) return { errors };
  return { parsed: { phone, email, amountPaise, dueDate, note: note || null } };
}

export const openingKind: KindHandler = {
  async validateChunk(vc, rows): Promise<Verdict[]> {
    const judged = rows.map((row) => ({ row, result: judge(vc, row) }));
    const ok = judged.flatMap((j) =>
      "parsed" in j.result ? [{ row: j.row, p: j.result.parsed }] : [],
    );
    const phones = [...new Set(ok.flatMap((r) => (r.p.phone ? [r.p.phone] : [])))];
    const emails = [...new Set(ok.flatMap((r) => (r.p.email ? [r.p.email] : [])))];

    // One lookup of the residents of the chunk, in this organisation and the person's scope.
    const scope = vc.scope;
    const found =
      phones.length + emails.length === 0
        ? []
        : await vc.tx
            .select({
              id: residents.id,
              phone: residents.phoneE164,
              email: residents.email,
            })
            .from(residents)
            .where(
              and(
                eq(residents.orgId, vc.batch.orgId),
                or(
                  phones.length > 0 ? inArray(residents.phoneE164, phones) : undefined,
                  emails.length > 0 ? inArray(residents.email, emails) : undefined,
                ),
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
    // One lookup of the live opening balances of those residents.
    const liveIds = new Set(
      found.length === 0
        ? []
        : (
            await vc.tx.execute<{ resident_id: string }>(sql`
              select resident_id from invoices
               where org_id = ${vc.batch.orgId}::uuid and kind = 'opening_balance'
                 and status <> 'void' and ${inList(
                   sql`resident_id::text`,
                   found.map((f) => f.id),
                 )}`)
          ).rows.map((r) => r.resident_id),
    );
    // One lookup of earlier chunks of this file.
    const lowest = ok.length > 0 ? Math.min(...ok.map((r) => r.row.rowNumber)) : 0;
    const earlierIds = new Map<string, number>(
      found.length === 0
        ? []
        : (
            await vc.tx.execute<{ row_number: number; resident_id: string }>(sql`
              select row_number, norm->>'residentId' as resident_id from import_rows
               where batch_id = ${vc.batch.id}::uuid and row_number < ${lowest}
                 and outcome in ('valid', 'exists')
                 and ${inList(
                   sql`norm->>'residentId'`,
                   found.map((f) => f.id),
                 )}
               order by row_number desc`)
          ).rows.map((r): [string, number] => [r.resident_id, r.row_number]),
    );

    const verdicts = new Map<string, Verdict>();
    const seenInChunk = new Map<string, number>();
    for (const { row, p } of ok) {
      const matches = found.filter((f) => (p.phone ? f.phone === p.phone : f.email === p.email));
      const invalid = (error: RowError): Verdict => ({
        id: row.id,
        outcome: "invalid",
        errors: [error],
        norm: null,
      });
      if (matches.length === 0) {
        verdicts.set(
          row.id,
          invalid(
            err(
              p.phone ? "residentPhone" : "residentEmail",
              "RESIDENT_NOT_FOUND",
              "No resident here has this phone or email.",
            ),
          ),
        );
        continue;
      }
      if (matches.length > 1) {
        verdicts.set(
          row.id,
          invalid(
            err(
              p.phone ? "residentPhone" : "residentEmail",
              "AMBIGUOUS_RESIDENT",
              "More than one resident has this phone or email.",
            ),
          ),
        );
        continue;
      }
      const resident = matches[0]!;
      const before = seenInChunk.get(resident.id) ?? earlierIds.get(resident.id);
      const norm: OpeningNorm = {
        residentId: resident.id,
        amountPaise: p.amountPaise,
        dueDate: p.dueDate,
        note: p.note,
      };
      if (before !== undefined) {
        verdicts.set(
          row.id,
          invalid(
            err("residentPhone", "DUPLICATE_IN_FILE", `This resident is also in row ${before}.`),
          ),
        );
      } else if (liveIds.has(resident.id)) {
        verdicts.set(row.id, {
          id: row.id,
          outcome: "exists",
          errors: [err("residentPhone", "EXISTS", "This resident already has an opening balance.")],
          norm,
        });
        seenInChunk.set(resident.id, row.rowNumber);
      } else {
        verdicts.set(row.id, { id: row.id, outcome: "valid", errors: [], norm });
        seenInChunk.set(resident.id, row.rowNumber);
      }
    }
    return judged.map(({ row, result }) =>
      "errors" in result
        ? { id: row.id, outcome: "invalid" as const, errors: result.errors, norm: null }
        : verdicts.get(row.id)!,
    );
  },

  async finishValidation(tx, batch) {
    const { rows } = await tx.execute<{ n: number; total: string }>(sql`
      select count(*)::int as n, coalesce(sum((norm->>'amountPaise')::bigint), 0)::text as total
        from import_rows where batch_id = ${batch.id}::uuid and outcome = 'valid'`);
    return { control: { count: rows[0]?.n ?? 0, totalPaise: Number(rows[0]?.total ?? 0) } };
  },

  async commitRow(cc: CommitContext, row: StagedRow): Promise<string> {
    const norm = row.norm as OpeningNorm;
    const { batch } = cc;
    if (!batch.source || !batch.note || !batch.cutoverDate) {
      throw new AppError("VALIDATION_FAILED", "The batch has no provenance.");
    }
    const [property] = await cc.tx
      .select({ timezone: properties.timezone })
      .from(properties)
      .where(and(eq(properties.id, batch.propertyId), eq(properties.orgId, batch.orgId)));
    const today = propertyDate(cc.now, property?.timezone ?? "Asia/Kolkata");
    if (norm.amountPaise < 0) {
      // An advance the resident holds: an unallocated opening payment (credit), no invoice.
      const paid = await recordPaymentInTx(
        cc.tx,
        { system: true, orgId: batch.orgId },
        {
          residentId: norm.residentId,
          propertyId: batch.propertyId,
          amountPaise: -norm.amountPaise,
          method: "opening_balance",
          receivedOn: batch.cutoverDate < today ? batch.cutoverDate : today,
          reference: `import:${batch.id}`,
          note: `Advance credit as of ${batch.cutoverDate}; source: ${batch.source}`,
          invoiceIds: [],
          idempotencyKey: `import-${row.id}`,
        },
        cc.now,
      );
      return paid.paymentId;
    }
    const issued = await issueOpeningBalance(cc.tx, {
      orgId: batch.orgId,
      propertyId: batch.propertyId,
      residentId: norm.residentId,
      amountPaise: norm.amountPaise,
      issueDate: today,
      dueDate: norm.dueDate,
      provenance: {
        source: batch.source,
        batchNote: batch.note,
        rowNote: norm.note,
        cutoverDate: batch.cutoverDate,
        batchId: batch.id,
      },
      actor: { userId: cc.actor.userId, role: cc.actor.role as never },
    });
    return issued.id;
  },
};
