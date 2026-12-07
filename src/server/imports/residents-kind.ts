import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { idLast4Of, looksLikeAadhaar, normalizeHeader } from "@/lib/imports/fields";
import { lastFour, normalizeName } from "@/lib/residents";
import { inList } from "../db/in-list";
import { findDuplicatesBatch, type DuplicateCandidate } from "../residents/duplicates";
import { createResidentSchema, insertResident, residentFields } from "../residents/residents";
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
 * Kind `residents` (F5.1, F4.4): a row is a resident profile. The row rules are the residents
 * form's own schema (phone to E.164, email, lengths, ID last 4 only), so a file and the form
 * can't disagree; the commit calls the form's write on the job's transaction.
 */

const fieldsSchema = z.strictObject(residentFields);

const ID_TYPE_WORDS: Record<string, string> = {
  none: "none",
  noid: "none",
  passport: "passport",
  drivinglicence: "driving_licence",
  drivinglicense: "driving_licence",
  dl: "driving_licence",
  voterid: "voter_id",
  voter: "voter_id",
  pan: "pan",
  other: "other",
  otherid: "other",
};
const AADHAAR_WORDS = new Set(["aadhaar", "aadhar", "adhar", "uid", "aadhaarcard", "aadharcard"]);

const SPEC_FIELD = {
  fullName: "fullName",
  phone: "phone",
  email: "email",
  emergencyName: "emergencyName",
  emergencyPhone: "emergencyPhone",
  emergencyRelation: "emergencyRelation",
  idNumber: "idNumber",
  notes: "notes",
} as const;

/** One zod issue as a row error: blank → REQUIRED, too long → TOO_LONG, else INVALID_FORMAT. */
function issueToError(issue: z.core.$ZodIssue, raw: Record<string, string>): RowError {
  const field = String(issue.path[0] ?? "") || null;
  const blank = field !== null && (raw[field] ?? "").trim() === "";
  const code = blank ? "REQUIRED" : issue.code === "too_big" ? "TOO_LONG" : "INVALID_FORMAT";
  return { field, code, message: issue.message };
}

export interface ResidentNorm extends Record<string, unknown> {
  fullName: string;
  phone: string;
  email: string | null;
  emergencyName: string | null;
  emergencyPhone: string | null;
  emergencyRelation: string | null;
  idDocType: string;
  idNumber: string | null;
  notes: string | null;
  nameKey: string;
  idLast4: string | null;
}

/** A row's values through the residents rules: the normalised values, or the errors. */
export function judgeResident(
  vc: Pick<ValidateContext, "headerOf">,
  row: StagedRow,
  propertyId: string,
): { norm: ResidentNorm } | { errors: RowError[] } {
  const errors: RowError[] = [];
  const raw: Record<string, string> = {};
  for (const field of Object.keys(SPEC_FIELD)) raw[field] = cellOf(vc, row, field);
  const idTypeCell = cellOf(vc, row, "idType");
  const idTypeKey = normalizeHeader(idTypeCell);
  let idDocType: string = "none";
  if (AADHAAR_WORDS.has(idTypeKey)) {
    errors.push({
      field: "idType",
      code: "AADHAAR_NOT_ALLOWED",
      message: "Aadhaar numbers can't be stored. Use another ID type, or leave it blank.",
    });
  } else if (idTypeKey !== "") {
    const known = ID_TYPE_WORDS[idTypeKey];
    if (known) idDocType = known;
    else {
      errors.push({
        field: "idType",
        code: "INVALID_FORMAT",
        message: "Use none, passport, driving licence, voter ID, PAN or other.",
      });
    }
  }
  if (looksLikeAadhaar(raw.idNumber!)) {
    errors.push({
      field: "idNumber",
      code: "AADHAAR_NOT_ALLOWED",
      message: "That looks like an Aadhaar number. Aadhaar numbers can't be stored.",
    });
  }
  const parsed = fieldsSchema.safeParse({
    fullName: raw.fullName,
    phone: raw.phone,
    email: raw.email,
    emergencyName: raw.emergencyName,
    emergencyPhone: raw.emergencyPhone,
    emergencyRelation: raw.emergencyRelation,
    idDocType,
    idNumber: idLast4Of(raw.idNumber!),
    preferredPropertyId: propertyId,
    notes: raw.notes,
  });
  if (!parsed.success) errors.push(...parsed.error.issues.map((issue) => issueToError(issue, raw)));
  if (errors.length > 0 || !parsed.success) return { errors };
  const value = parsed.data;
  return {
    norm: {
      fullName: value.fullName,
      phone: value.phone,
      email: value.email,
      emergencyName: value.emergencyName,
      emergencyPhone: value.emergencyPhone,
      emergencyRelation: value.emergencyRelation,
      idDocType: value.idDocType,
      idNumber: value.idDocType !== "none" ? value.idNumber : null,
      notes: value.notes,
      nameKey: normalizeName(value.fullName),
      idLast4: value.idDocType !== "none" && value.idNumber ? lastFour(value.idNumber) : null,
    },
  };
}

interface Probe {
  rowNumber: number;
  phone: string;
  email: string | null;
  nameKey: string;
  idLast4: string | null;
}

function sameResident(a: Probe, b: Probe): boolean {
  return (
    a.phone === b.phone ||
    (a.email !== null && a.email === b.email) ||
    (a.idLast4 !== null && a.idLast4 === b.idLast4 && a.nameKey === b.nameKey)
  );
}

function duplicateError(candidates: DuplicateCandidate[], earlierRow: number | null): RowError {
  const parts: string[] = [];
  if (candidates.length > 0) {
    parts.push(
      `Looks like ${candidates
        .slice(0, 3)
        .map((c) => `${c.fullName} (${c.maskedPhone})`)
        .join(", ")}`,
    );
  }
  if (earlierRow !== null) parts.push(`the same person as row ${earlierRow} of this file`);
  return {
    field: "phone",
    code: "POSSIBLE_DUPLICATE",
    message: `${parts.join("; ")}. Skip this row, or create it anyway.`,
    ...(candidates.length > 0 ? { candidates } : {}),
    ...(earlierRow !== null ? { earlierRow } : {}),
  };
}

export const residentsKind: KindHandler = {
  async validateChunk(vc, rows): Promise<Verdict[]> {
    const judged = rows.map((row) => ({
      row,
      result: judgeResident(vc, row, vc.batch.propertyId),
    }));
    const ok = judged.flatMap((j) =>
      "norm" in j.result ? [{ row: j.row, norm: j.result.norm }] : [],
    );
    const probes: Probe[] = ok.map(({ row, norm }) => ({
      rowNumber: row.rowNumber,
      phone: norm.phone,
      email: norm.email,
      nameKey: norm.nameKey,
      idLast4: norm.idLast4,
    }));

    // One lookup for the whole chunk among existing residents (this organisation only).
    const existing = await findDuplicatesBatch(
      vc.tx,
      vc.batch.orgId,
      probes.map((p) => ({
        phone: p.phone,
        email: p.email,
        nameNormalized: p.nameKey,
        idDocLast4: p.idLast4,
      })),
    );

    // One lookup among rows of earlier chunks of this file.
    const lowest = probes.length > 0 ? Math.min(...probes.map((p) => p.rowNumber)) : 0;
    const phones = probes.map((p) => p.phone);
    const emails = probes.flatMap((p) => (p.email ? [p.email] : []));
    const names = probes.flatMap((p) => (p.idLast4 ? [p.nameKey] : []));
    const last4s = probes.flatMap((p) => (p.idLast4 ? [p.idLast4] : []));
    const earlier: Probe[] =
      probes.length === 0
        ? []
        : (
            await vc.tx.execute<{
              row_number: number;
              phone: string;
              email: string | null;
              name_key: string;
              id_last4: string | null;
            }>(sql`
              select row_number, norm->>'phone' as phone, norm->>'email' as email,
                     norm->>'nameKey' as name_key, norm->>'idLast4' as id_last4
                from import_rows
               where batch_id = ${vc.batch.id}::uuid and row_number < ${lowest}
                 and outcome in ('valid', 'duplicate')
                 and (${inList(sql`norm->>'phone'`, phones)}
                      or ${inList(sql`norm->>'email'`, emails)}
                      or (${inList(sql`norm->>'nameKey'`, names)}
                          and ${inList(sql`norm->>'idLast4'`, last4s)}))
               order by row_number`)
          ).rows.map((r) => ({
            rowNumber: r.row_number,
            phone: r.phone,
            email: r.email,
            nameKey: r.name_key,
            idLast4: r.id_last4,
          }));

    const seen: Probe[] = [...earlier];
    const verdicts = new Map<string, Verdict>();
    ok.forEach(({ row, norm }, index) => {
      const probe = probes[index]!;
      const candidates = existing[index]!;
      const earlierMatch = seen.find(
        (s) => s.rowNumber < probe.rowNumber && sameResident(s, probe),
      );
      if (candidates.length > 0 || earlierMatch) {
        verdicts.set(row.id, {
          id: row.id,
          outcome: "duplicate",
          errors: [duplicateError(candidates, earlierMatch?.rowNumber ?? null)],
          norm,
        });
      } else {
        verdicts.set(row.id, { id: row.id, outcome: "valid", errors: [], norm });
      }
      seen.push(probe);
    });
    return judged.map(({ row, result }) => {
      if ("errors" in result)
        return { id: row.id, outcome: "invalid", errors: result.errors, norm: null };
      return verdicts.get(row.id)!;
    });
  },

  async commitRow(cc: CommitContext, row: StagedRow): Promise<string> {
    const norm = row.norm as ResidentNorm;
    const input = createResidentSchema.parse({
      fullName: norm.fullName,
      phone: norm.phone,
      email: norm.email,
      emergencyName: norm.emergencyName,
      emergencyPhone: norm.emergencyPhone,
      emergencyRelation: norm.emergencyRelation,
      idDocType: norm.idDocType,
      idNumber: norm.idNumber,
      preferredPropertyId: cc.batch.propertyId,
      notes: norm.notes,
      confirmDuplicate: row.outcome === "duplicate" && row.resolution === "create",
    });
    const { residentId } = await insertResident(
      cc.tx,
      { orgId: cc.batch.orgId, userId: cc.actor.userId, role: cc.actor.role },
      input,
      { importBatchId: cc.batch.id },
    );
    return residentId;
  },
};
