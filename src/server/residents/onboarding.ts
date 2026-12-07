import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { documents, residents } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { idField, loadResidentOwnOrStaff, notFound, snapshotOf, type ResidentDeps } from "./common";
import { residentFields } from "./residents";

/*
 * The resident's side (F4.3, spec residents): the portal's own record, the resumable
 * three-step onboarding and the limited profile edit. Everything is the resident's own record
 * only: another resident's id is `NOT_FOUND` (the ◐ "own" cells of the matrix); staff use the
 * residents pages instead and are `FORBIDDEN` here.
 */

export const ONBOARDING_STEPS = 3;

/**
 * Only a resident acts here. Reads ask for `resident.view` (a read, allowed while the
 * organisation is read-only or closed, so the portal stays readable); writes for
 * `resident.manage`.
 */
function authorizeResident(
  ctx: AuthzCtx,
  permission: "resident.view" | "resident.manage" = "resident.manage",
): void {
  authorize(ctx, permission);
  if (ctx.role !== "resident") throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
}

/** The fields a resident may change themselves (no email, ID or notes). */
const ownFields = {
  phone: residentFields.phone,
  emergencyName: residentFields.emergencyName,
  emergencyPhone: residentFields.emergencyPhone,
  emergencyRelation: residentFields.emergencyRelation,
};

export const saveOnboardingSchema = z.discriminatedUnion("step", [
  z.strictObject({ residentId: idField, step: z.literal(1), ...ownFields }),
  z.strictObject({
    residentId: idField,
    step: z.literal(2),
    idDocType: residentFields.idDocType,
    idNumber: residentFields.idNumber,
  }),
  z.strictObject({
    residentId: idField,
    step: z.literal(3),
    rulesAccepted: z.literal(true, { error: "Accept the house rules to continue." }),
  }),
]);
export const updateOwnProfileSchema = z.strictObject({ residentId: idField, ...ownFields });
export const ownResidentSchema = z.strictObject({ residentId: idField });

export interface OwnResident {
  id: string;
  fullName: string;
  email: string | null;
  phone: string;
  emergencyName: string | null;
  emergencyPhone: string | null;
  emergencyRelation: string | null;
  idDocType: string;
  idDocLast4: string | null;
  onboardingStatus: "not_invited" | "invited" | "in_progress" | "submitted";
  verificationStatus: "pending" | "verified" | "rejected";
  verificationReason: string | null;
  /** Steps saved so far (0 to 3). */
  stepsDone: number;
  /** Where a resumed session continues: the first unfinished step (4 when all are done). */
  nextStep: number;
  uploaded: { id_proof: boolean; agreement: boolean };
}

/** The signed-in resident's record id in this organisation, or `NOT_FOUND`. */
export async function ownResidentId(ctx: AuthzCtx, deps: ResidentDeps = {}): Promise<string> {
  authorizeResident(ctx, "resident.view");
  return withTenant(
    ctx,
    async (tx) => {
      const [row] = await tx
        .select({ id: residents.id })
        .from(residents)
        .where(and(eq(residents.orgId, ctx.orgId), eq(residents.userId, ctx.userId)));
      if (!row) throw notFound();
      return row.id;
    },
    deps.database ?? db(),
  );
}

/**
 * `getOwnResident` (AC8, AC11): the resident's own record with their onboarding position, for
 * the portal. Another resident's id → `NOT_FOUND`.
 */
export async function getOwnResident(
  ctx: AuthzCtx,
  rawInput: z.input<typeof ownResidentSchema>,
  deps: ResidentDeps = {},
): Promise<OwnResident> {
  const { residentId } = ownResidentSchema.parse(rawInput);
  authorizeResident(ctx, "resident.view");
  return withTenant(
    ctx,
    async (tx) => {
      const row = await loadResidentOwnOrStaff(tx, ctx, "resident.view", residentId);
      const docs = await tx
        .select({ kind: documents.kind, status: documents.status })
        .from(documents)
        .where(
          and(
            eq(documents.orgId, ctx.orgId),
            eq(documents.ownerType, "resident"),
            eq(documents.ownerId, row.id),
          ),
        );
      const has = (kind: string) =>
        docs.some((doc) => doc.kind === kind && doc.status !== "pending_upload");
      return {
        id: row.id,
        fullName: row.fullName,
        email: row.email,
        phone: row.phoneE164,
        emergencyName: row.emergencyName,
        emergencyPhone: row.emergencyPhoneE164,
        emergencyRelation: row.emergencyRelation,
        idDocType: row.idDocType,
        idDocLast4: row.idDocLast4,
        onboardingStatus: row.onboardingStatus,
        verificationStatus: row.verificationStatus,
        verificationReason: row.verificationReason,
        stepsDone: row.onboardingStep,
        nextStep: row.onboardingStep + 1,
        uploaded: { id_proof: has("id_proof"), agreement: has("agreement") },
      };
    },
    deps.database ?? db(),
  );
}

/**
 * `completeOnboarding` step save (AC8): step 1 confirms the details and the emergency contact,
 * step 2 the ID (type and last 4; the ID proof and the agreement must be uploaded first), step 3
 * accepts the house rules and submits. Each save moves `onboarding_status` from invited to
 * `in_progress`, and the last to `submitted`; a step can't be skipped (`INVALID_TRANSITION`), an
 * earlier one can be saved again until submission. A resumed session continues at `nextStep`
 * with the earlier answers. Audited per save (`resident.onboarding_saved`, and
 * `resident.onboarding_submitted` for the last).
 */
export async function saveOnboardingStep(
  ctx: AuthzCtx,
  rawInput: z.input<typeof saveOnboardingSchema>,
  deps: ResidentDeps = {},
): Promise<{ residentId: string; stepsDone: number; status: string }> {
  const input = saveOnboardingSchema.parse(rawInput);
  authorizeResident(ctx);
  const now = (deps.clock ?? { now: () => new Date() }).now();
  return withTenant(
    ctx,
    async (tx) => {
      const before = await loadResidentOwnOrStaff(
        tx,
        ctx,
        "resident.manage",
        input.residentId,
        "update",
      );
      if (before.onboardingStatus === "submitted") {
        throw new AppError("INVALID_TRANSITION", "You have already submitted your registration.");
      }
      if (input.step > before.onboardingStep + 1) {
        throw new AppError("INVALID_TRANSITION", "Finish the earlier step first.");
      }
      const set: Partial<typeof residents.$inferInsert> = { updatedAt: now };
      if (input.step === 1) {
        set.phoneE164 = input.phone;
        set.emergencyName = input.emergencyName;
        set.emergencyPhoneE164 = input.emergencyPhone;
        set.emergencyRelation = input.emergencyRelation;
      } else if (input.step === 2) {
        const docs = await tx
          .select({ kind: documents.kind, status: documents.status })
          .from(documents)
          .where(
            and(
              eq(documents.orgId, ctx.orgId),
              eq(documents.ownerType, "resident"),
              eq(documents.ownerId, before.id),
            ),
          );
        const has = (kind: string) =>
          docs.some((doc) => doc.kind === kind && doc.status !== "pending_upload");
        if (!has("id_proof") || !has("agreement")) {
          throw new AppError("VALIDATION_FAILED", "Upload your ID and your agreement first.", {
            documents: ["Upload your ID and your agreement first."],
          });
        }
        set.idDocType = input.idDocType;
        const last4 = input.idNumber?.replace(/\s+/g, "").slice(-4).toUpperCase();
        set.idDocLast4 = input.idDocType === "none" ? null : (last4 ?? before.idDocLast4);
      } else {
        set.rulesAckAt = now;
      }
      set.onboardingStep = Math.max(before.onboardingStep, input.step);
      set.onboardingStatus = input.step === 3 ? "submitted" : "in_progress";
      const [after] = await tx
        .update(residents)
        .set(set)
        .where(and(eq(residents.id, before.id), eq(residents.orgId, ctx.orgId)))
        .returning();
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: input.step === 3 ? "resident.onboarding_submitted" : "resident.onboarding_saved",
        entity: { type: "resident", id: before.id },
        propertyId: before.preferredPropertyId,
        before: { ...snapshotOf(before), onboardingStep: before.onboardingStep },
        after: { ...snapshotOf(after!), onboardingStep: after!.onboardingStep, step: input.step },
      });
      return {
        residentId: before.id,
        stepsDone: after!.onboardingStep,
        status: after!.onboardingStatus,
      };
    },
    deps.database ?? db(),
  );
}

/**
 * `updateOwnProfile` (resident.manage ◐ own, AC8): phone and emergency contact only; the email
 * can't be changed here. Another resident's id → `NOT_FOUND`. Audited as `resident.updated`.
 */
export async function updateOwnProfile(
  ctx: AuthzCtx,
  rawInput: z.input<typeof updateOwnProfileSchema>,
  deps: ResidentDeps = {},
): Promise<{ residentId: string }> {
  const input = updateOwnProfileSchema.parse(rawInput);
  authorizeResident(ctx);
  return withTenant(
    ctx,
    async (tx) => {
      const before = await loadResidentOwnOrStaff(
        tx,
        ctx,
        "resident.manage",
        input.residentId,
        "update",
      );
      const [after] = await tx
        .update(residents)
        .set({
          phoneE164: input.phone,
          emergencyName: input.emergencyName,
          emergencyPhoneE164: input.emergencyPhone,
          emergencyRelation: input.emergencyRelation,
          updatedAt: new Date(),
        })
        .where(and(eq(residents.id, before.id), eq(residents.orgId, ctx.orgId)))
        .returning();
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "resident.updated",
        entity: { type: "resident", id: before.id },
        propertyId: before.preferredPropertyId,
        before: snapshotOf(before),
        after: snapshotOf(after!),
      });
      return { residentId: before.id };
    },
    deps.database ?? db(),
  );
}
