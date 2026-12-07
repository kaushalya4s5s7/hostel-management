import "server-only";
import { and, asc, eq, isNotNull, or } from "drizzle-orm";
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
