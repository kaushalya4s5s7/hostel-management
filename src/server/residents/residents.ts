import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  ID_DOC_TYPES,
  lastFour,
  normalizeName,
  normalizePhone,
  ONBOARDING_STATUSES,
  VERIFICATION_STATUSES,
} from "@/lib/residents";
import { recordAudit } from "../audit/record";
import { actionLabel } from "../audit/actions";
import { db } from "../db/client";
import { auditLog, documents, properties, residents, user } from "../db/schema";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { findDuplicates, PossibleDuplicateError } from "./duplicates";
import {
  authorizeStaff,
  idField,
  loadResident,
  notFound,
  snapshotOf,
  UUID,
  type ResidentDeps,
  type ResidentRecord,
} from "./common";

/*
 * Resident profiles (F4.1, spec residents). Reads need `resident.view`, writes
 * `resident.manage`; a resident is in a staff member's scope through the preferred property
 * (no preferred property: the whole organisation's staff see them). The ID number is never
 * stored: only its last 4 characters.
 */

const blankToNull = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? null : value;

const optionalText = (label: string, max: number) =>
  z.preprocess(
    blankToNull,
    z
      .string({ error: `Enter ${label}.` })
      .trim()
      .max(max, `Use at most ${max} characters.`)
      .nullable()
      .default(null),
  );

const phoneField = (label: string) =>
  z
    .string({ error: `Enter ${label}.` })
    .trim()
    .min(1, `Enter ${label}.`)
    .max(30, "Use at most 30 characters.")
    .transform((value, ctx) => {
      const phone = normalizePhone(value);
      if (!phone) {
        ctx.addIssue({
          code: "custom",
          message: "Enter a phone number like 98765 43210, or with a country code (+44…).",
        });
        return z.NEVER;
      }
      return phone;
    });

const optionalPhone = (label: string) =>
  z.preprocess(blankToNull, phoneField(label).nullable().default(null));

export const residentFields = {
  fullName: z
    .string({ error: "Enter the full name." })
    .trim()
    .min(1, "Enter the full name.")
    .max(100, "Use at most 100 characters."),
  phone: phoneField("a phone number"),
  email: z.preprocess(
    blankToNull,
    z
      .string({ error: "Enter an email address." })
      .trim()
      .toLowerCase()
      .max(254, "Use at most 254 characters.")
      .pipe(z.email("Enter an email address like name@example.com."))
      .nullable()
      .default(null),
  ),
  emergencyName: optionalText("the emergency contact's name", 100),
  emergencyPhone: optionalPhone("the emergency contact's phone"),
  emergencyRelation: optionalText("the relation", 50),
  idDocType: z.enum(ID_DOC_TYPES, { error: "Choose an ID type." }).default("none"),
  // Whatever is typed, only the last 4 characters are ever kept (N6).
  idNumber: z.preprocess(
    blankToNull,
    z.string().trim().max(40, "Use at most 40 characters.").nullable().default(null),
  ),
  preferredPropertyId: z.preprocess(blankToNull, idField.nullable().default(null)),
  notes: optionalText("notes", 1000),
};

export const createResidentSchema = z.strictObject({
  ...residentFields,
  // "Create anyway" after a POSSIBLE_DUPLICATE (F4.4).
  confirmDuplicate: z.boolean().optional(),
});
export const updateResidentSchema = z.strictObject({
  residentId: idField,
  ...residentFields,
});
export const residentIdSchema = z.strictObject({ residentId: idField });

type Fields = z.output<z.ZodObject<typeof residentFields>>;

function valuesOf(input: Fields) {
  const last4 = input.idNumber && input.idDocType !== "none" ? lastFour(input.idNumber) : null;
  return {
    fullName: input.fullName,
    nameNormalized: normalizeName(input.fullName),
    email: input.email,
    phoneE164: input.phone,
    emergencyName: input.emergencyName,
    emergencyPhoneE164: input.emergencyPhone,
    emergencyRelation: input.emergencyRelation,
    idDocType: input.idDocType,
    idDocLast4: last4 || null,
    preferredPropertyId: input.preferredPropertyId,
    notes: input.notes,
  };
}

/**
 * The preferred property must be in the caller's scope and not archived; another
 * organisation's, an unknown or an out-of-scope one is `NOT_FOUND`.
 */
async function checkPreferredProperty(
  tx: Parameters<Parameters<typeof withTenant>[1]>[0],
  ctx: AuthzCtx,
  propertyId: string | null,
): Promise<void> {
  if (propertyId === null) return;
  if (!UUID.test(propertyId)) throw notFound();
  authorize(ctx, "resident.manage", { orgId: ctx.orgId, propertyId });
  const [property] = await tx
    .select({ status: properties.status })
    .from(properties)
    .where(and(eq(properties.id, propertyId), eq(properties.orgId, ctx.orgId)));
  if (!property) throw notFound();
  if (property.status === "archived") {
    throw new AppError("INVALID_TRANSITION", "This property is archived and can't be chosen.");
  }
}

/**
 * `createResident` (`resident.manage`, AC1, AC3): validates, normalises (phone to E.164, email
 * lower case, name key), refuses a possible duplicate in this organisation with the candidates
 * unless `confirmDuplicate`, and keeps only the last 4 of the ID. Audited as
 * `resident.created`, or `resident.duplicate_confirmed` when the user went ahead past a warning
 * (the one audit row of that creation).
 */
export async function createResident(
  ctx: AuthzCtx,
  rawInput: z.input<typeof createResidentSchema>,
  deps: ResidentDeps = {},
): Promise<{ residentId: string }> {
  authorizeStaff(ctx, "resident.manage");
  const input = createResidentSchema.parse(rawInput);
  if (input.preferredPropertyId !== null) {
    if (!UUID.test(input.preferredPropertyId)) throw notFound();
    authorize(ctx, "resident.manage", { orgId: ctx.orgId, propertyId: input.preferredPropertyId });
  }
  return withTenant(
    ctx,
    async (tx) => {
      await checkPreferredProperty(tx, ctx, input.preferredPropertyId);
      return insertResident(tx, { orgId: ctx.orgId, userId: ctx.userId, role: ctx.role }, input);
    },
    deps.database ?? db(),
  );
}

/**
 * The write of `createResident` on a transaction the caller owns: duplicate review, the insert
 * and its one audit row. The bulk import's commit job calls this with its own transaction, so
 * a row from a file follows exactly the rules of the form (spec bulk-import "no second copy").
 * The caller has authorised `resident.manage` and checked the preferred property.
 * `importBatchId` is recorded on the audit row when the resident comes from an import.
 */
export async function insertResident(
  tx: Parameters<Parameters<typeof withTenant>[1]>[0],
  actor: { orgId: string; userId: string; role: string },
  input: z.output<typeof createResidentSchema>,
  options: { importBatchId?: string } = {},
): Promise<{ residentId: string }> {
  const values = valuesOf(input);
  const candidates = await findDuplicates(tx, actor.orgId, {
    phone: values.phoneE164,
    email: values.email,
    nameNormalized: values.nameNormalized,
    idDocLast4: values.idDocLast4,
  });
  if (candidates.length > 0 && !input.confirmDuplicate) {
    throw new PossibleDuplicateError(candidates);
  }
  const [row] = await tx
    .insert(residents)
    .values({ orgId: actor.orgId, ...values })
    .returning();
  // One audit row per mutation (invariant 6): a confirmed duplicate is the same creation,
  // recorded under its own action with the candidates the user saw.
  await recordAudit(tx, {
    orgId: actor.orgId,
    actor: { userId: actor.userId, role: actor.role },
    action: candidates.length > 0 ? "resident.duplicate_confirmed" : "resident.created",
    entity: { type: "resident", id: row!.id },
    propertyId: row!.preferredPropertyId,
    after: {
      ...snapshotOf(row!),
      ...(candidates.length > 0 ? { candidateIds: candidates.map((c) => c.id) } : {}),
      ...(options.importBatchId ? { importBatchId: options.importBatchId } : {}),
    },
  });
  return { residentId: row!.id };
}

/**
 * `updateResident` (`resident.manage`, AC1, AC2): the same fields as create. A resident whose
 * preferred property is outside the caller's scope, or another organisation's → `NOT_FOUND`.
 * A blank ID number keeps the ID last 4 already stored (the form never shows the number).
 * Audited as `resident.updated` with before and after.
 */
export async function updateResident(
  ctx: AuthzCtx,
  rawInput: z.input<typeof updateResidentSchema>,
  deps: ResidentDeps = {},
): Promise<{ residentId: string }> {
  authorizeStaff(ctx, "resident.manage");
  const { residentId, ...input } = updateResidentSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const before = await loadResident(tx, ctx, "resident.manage", residentId, "update");
      if (input.preferredPropertyId !== before.preferredPropertyId) {
        await checkPreferredProperty(tx, ctx, input.preferredPropertyId);
      }
      const values = valuesOf(input);
      const keepLast4 = input.idNumber === null && input.idDocType !== "none";
      const [after] = await tx
        .update(residents)
        .set({
          ...values,
          idDocLast4: keepLast4 ? before.idDocLast4 : values.idDocLast4,
          updatedAt: new Date(),
        })
        .where(and(eq(residents.id, residentId), eq(residents.orgId, ctx.orgId)))
        .returning();
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "resident.updated",
        entity: { type: "resident", id: residentId },
        propertyId: after!.preferredPropertyId,
        before: snapshotOf(before),
        after: snapshotOf(after!),
      });
      return { residentId };
    },
    deps.database ?? db(),
  );
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

export const listResidentsSchema = z.strictObject({
  q: z.string().trim().max(100).optional(),
  onboarding: z.enum(ONBOARDING_STATUSES).optional(),
  verification: z.enum(VERIFICATION_STATUSES).optional(),
  page: z.number().int().min(1).max(100_000).optional(),
});

export interface ResidentSummary {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
  status: ResidentRecord["status"];
  onboardingStatus: ResidentRecord["onboardingStatus"];
  verificationStatus: ResidentRecord["verificationStatus"];
  preferredPropertyName: string | null;
}

export interface ResidentPage {
  residents: ResidentSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/** `%`, `_` and `\` in a search term are text, not wildcards. */
function likeTerm(term: string): string {
  return `%${term.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** The residents a caller's property scope admits: preferred property in scope, or none. */
function scopeCondition(ctx: AuthzCtx): SQL | undefined {
  if (ctx.propertyScope === "all") return undefined;
  return ctx.propertyScope.length === 0
    ? isNull(residents.preferredPropertyId)
    : or(
        isNull(residents.preferredPropertyId),
        inArray(residents.preferredPropertyId, [...ctx.propertyScope]),
      );
}

/**
 * `listResidents` (`resident.view`, AC1, AC2): search by name, phone or email, filter by
 * onboarding and verification status, paged (`PAGE_SIZE`), newest first. Only residents in the
 * caller's property scope.
 */
export async function listResidents(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listResidentsSchema> = {},
  deps: ResidentDeps = {},
): Promise<ResidentPage> {
  authorizeStaff(ctx, "resident.view");
  const input = listResidentsSchema.parse(rawInput);
  const limits = deps.limits ?? env();
  const pageSize = Math.min(limits.PAGE_SIZE ?? 20, limits.MAX_PAGE_SIZE ?? 100);
  const page = input.page ?? 1;

  const conditions: (SQL | undefined)[] = [eq(residents.orgId, ctx.orgId), scopeCondition(ctx)];
  if (input.onboarding) conditions.push(eq(residents.onboardingStatus, input.onboarding));
  if (input.verification) conditions.push(eq(residents.verificationStatus, input.verification));
  if (input.q) {
    const digits = input.q.replace(/\D/g, "");
    conditions.push(
      or(
        ilike(residents.nameNormalized, likeTerm(normalizeName(input.q))),
        ilike(residents.email, likeTerm(input.q.toLowerCase())),
        digits.length >= 3 ? ilike(residents.phoneE164, likeTerm(digits)) : undefined,
      ),
    );
  }
  const where = and(...conditions);

  return withTenant(
    ctx,
    async (tx) => {
      const [counted] = await tx.select({ total: count() }).from(residents).where(where);
      const rows = await tx
        .select({
          id: residents.id,
          fullName: residents.fullName,
          phone: residents.phoneE164,
          email: residents.email,
          status: residents.status,
          onboardingStatus: residents.onboardingStatus,
          verificationStatus: residents.verificationStatus,
          preferredPropertyName: properties.name,
        })
        .from(residents)
        .leftJoin(
          properties,
          and(
            eq(properties.id, residents.preferredPropertyId),
            eq(properties.orgId, residents.orgId),
          ),
        )
        .where(where)
        .orderBy(desc(residents.createdAt), asc(residents.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return { residents: rows, total: counted?.total ?? 0, page, pageSize };
    },
    deps.database ?? db(),
  );
}

export interface TimelineEntry {
  id: string;
  at: Date;
  action: string;
  label: string;
  actorName: string | null;
  actorRole: string | null;
  reason: string | null;
  /** The fields whose value differs between the before and after snapshots. */
  changed: string[];
}

export interface ResidentDetail {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
  emergencyName: string | null;
  emergencyPhone: string | null;
  emergencyRelation: string | null;
  idDocType: ResidentRecord["idDocType"];
  idDocLast4: string | null;
  preferredPropertyId: string | null;
  preferredPropertyName: string | null;
  notes: string | null;
  status: ResidentRecord["status"];
  onboardingStatus: ResidentRecord["onboardingStatus"];
  verificationStatus: ResidentRecord["verificationStatus"];
  verificationReason: string | null;
  hasAccount: boolean;
  createdAt: Date;
  timeline: TimelineEntry[];
}

function changedFields(before: unknown, after: unknown): string[] {
  if (!before || !after || typeof before !== "object" || typeof after !== "object") return [];
  const a = before as Record<string, unknown>;
  const b = after as Record<string, unknown>;
  return Object.keys(b).filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
}

/**
 * `getResident` (`resident.view`, AC1, AC2): the profile and its timeline (this resident's
 * audit rows, newest first). Another organisation's resident, or one outside the caller's
 * property scope → `NOT_FOUND`.
 */
export async function getResident(
  ctx: AuthzCtx,
  rawInput: z.input<typeof residentIdSchema>,
  deps: ResidentDeps = {},
): Promise<ResidentDetail> {
  const { residentId } = residentIdSchema.parse(rawInput);
  authorizeStaff(ctx, "resident.view");
  return withTenant(
    ctx,
    async (tx) => {
      const row = await loadResident(tx, ctx, "resident.view", residentId);
      const [property] = row.preferredPropertyId
        ? await tx
            .select({ name: properties.name })
            .from(properties)
            .where(and(eq(properties.id, row.preferredPropertyId), eq(properties.orgId, ctx.orgId)))
        : [];
      const events = await tx
        .select({
          id: sql<string>`${auditLog.id}::text`,
          at: auditLog.createdAt,
          action: auditLog.action,
          actorRole: auditLog.actorRole,
          reason: auditLog.reason,
          before: auditLog.before,
          after: auditLog.after,
          actorName: user.name,
        })
        .from(auditLog)
        .leftJoin(user, eq(user.id, auditLog.actorUserId))
        .where(
          and(
            eq(auditLog.orgId, ctx.orgId),
            or(
              and(eq(auditLog.entityType, "resident"), eq(auditLog.entityId, row.id)),
              // The resident's documents (uploads, views of an ID proof) belong to the timeline.
              and(
                eq(auditLog.entityType, "document"),
                sql`${auditLog.entityId} in (select ${documents.id}::text from ${documents}
                     where ${documents.orgId} = ${ctx.orgId} and ${documents.ownerId} = ${row.id})`,
              ),
            ),
          ),
        )
        .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
        .limit(200);
      return {
        id: row.id,
        fullName: row.fullName,
        phone: row.phoneE164,
        email: row.email,
        emergencyName: row.emergencyName,
        emergencyPhone: row.emergencyPhoneE164,
        emergencyRelation: row.emergencyRelation,
        idDocType: row.idDocType,
        idDocLast4: row.idDocLast4,
        preferredPropertyId: row.preferredPropertyId,
        preferredPropertyName: property?.name ?? null,
        notes: row.notes,
        status: row.status,
        onboardingStatus: row.onboardingStatus,
        verificationStatus: row.verificationStatus,
        verificationReason: row.verificationReason,
        hasAccount: row.userId !== null,
        createdAt: row.createdAt,
        timeline: events.map((event) => ({
          id: event.id,
          at: event.at,
          action: event.action,
          label: actionLabel(event.action),
          actorName: event.actorName,
          actorRole: event.actorRole,
          reason: event.reason,
          changed: changedFields(event.before, event.after),
        })),
      };
    },
    deps.database ?? db(),
  );
}
