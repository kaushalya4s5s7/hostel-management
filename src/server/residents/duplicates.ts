import "server-only";
import { and, asc, eq, inArray, isNotNull, or } from "drizzle-orm";
import { maskPhone } from "@/lib/residents";
import { residents } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { AppError } from "../errors";

/*
 * Duplicate review (F4.4, spec residents). Candidates come from this organisation only (the
 * query filters `org_id`, and RLS says it again): the same normalised phone, the same email, or
 * the same normalised name with the same ID last 4. A candidate shows a masked phone, never
 * the number.
 */

export interface DuplicateCandidate {
  id: string;
  fullName: string;
  maskedPhone: string;
  status: (typeof residents.$inferSelect)["status"];
}

/** `POSSIBLE_DUPLICATE`: carries the candidates so the form can list them. */
export class PossibleDuplicateError extends AppError {
  readonly candidates: DuplicateCandidate[];
  constructor(candidates: DuplicateCandidate[]) {
    super(
      "POSSIBLE_DUPLICATE",
      "Someone with the same phone, email, or name and ID is already registered.",
    );
    this.candidates = candidates;
  }
}

const MAX_CANDIDATES = 10;

export async function findDuplicates(
  tx: Transaction,
  orgId: string,
  probe: {
    phone: string;
    email: string | null;
    nameNormalized: string;
    idDocLast4: string | null;
  },
): Promise<DuplicateCandidate[]> {
  const rows = await tx
    .select({
      id: residents.id,
      fullName: residents.fullName,
      phone: residents.phoneE164,
      status: residents.status,
    })
    .from(residents)
    .where(
      and(
        eq(residents.orgId, orgId),
        or(
          eq(residents.phoneE164, probe.phone),
          probe.email === null ? undefined : eq(residents.email, probe.email),
          probe.idDocLast4 === null
            ? undefined
            : and(
                eq(residents.nameNormalized, probe.nameNormalized),
                isNotNull(residents.idDocLast4),
                eq(residents.idDocLast4, probe.idDocLast4),
              ),
        ),
      ),
    )
    .orderBy(asc(residents.createdAt), asc(residents.id))
    .limit(MAX_CANDIDATES);
  return rows.map((row) => ({
    id: row.id,
    fullName: row.fullName,
    maskedPhone: maskPhone(row.phone),
    status: row.status,
  }));
}

export interface DuplicateProbe {
  phone: string;
  email: string | null;
  nameNormalized: string;
  idDocLast4: string | null;
}

/**
 * `findDuplicates` for many probes at once (bulk import's dry run): one query for the whole
 * chunk, matched per probe in memory by the same three rules. The candidates of each probe come
 * back in creation order, at most ten, like the single lookup. This organisation only.
 */
export async function findDuplicatesBatch(
  tx: Transaction,
  orgId: string,
  probes: readonly DuplicateProbe[],
): Promise<DuplicateCandidate[][]> {
  if (probes.length === 0) return [];
  const phones = [...new Set(probes.map((probe) => probe.phone))];
  const emails = [...new Set(probes.flatMap((probe) => (probe.email ? [probe.email] : [])))];
  const names = [
    ...new Set(probes.flatMap((probe) => (probe.idDocLast4 ? [probe.nameNormalized] : []))),
  ];
  const last4s = [
    ...new Set(probes.flatMap((probe) => (probe.idDocLast4 ? [probe.idDocLast4] : []))),
  ];
  const rows = await tx
    .select({
      id: residents.id,
      fullName: residents.fullName,
      phone: residents.phoneE164,
      email: residents.email,
      nameNormalized: residents.nameNormalized,
      idDocLast4: residents.idDocLast4,
      status: residents.status,
    })
    .from(residents)
    .where(
      and(
        eq(residents.orgId, orgId),
        or(
          inArray(residents.phoneE164, phones),
          emails.length === 0 ? undefined : inArray(residents.email, emails),
          names.length === 0
            ? undefined
            : and(
                inArray(residents.nameNormalized, names),
                isNotNull(residents.idDocLast4),
                inArray(residents.idDocLast4, last4s),
              ),
        ),
      ),
    )
    .orderBy(asc(residents.createdAt), asc(residents.id));
  return probes.map((probe) =>
    rows
      .filter(
        (row) =>
          row.phone === probe.phone ||
          (probe.email !== null && row.email === probe.email) ||
          (probe.idDocLast4 !== null &&
            row.idDocLast4 === probe.idDocLast4 &&
            row.nameNormalized === probe.nameNormalized),
      )
      .slice(0, MAX_CANDIDATES)
      .map((row) => ({
        id: row.id,
        fullName: row.fullName,
        maskedPhone: maskPhone(row.phone),
        status: row.status,
      })),
  );
}
