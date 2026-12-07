import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { finalizeEndedStay } from "../billing/final";
import { db } from "../db/client";
import { beds, notices, properties, residents, stays } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { roleAllows } from "../identity/permissions";
import {
  dateField,
  forbidden,
  idempotencyKeyField,
  idField,
  notFound,
  REASON_MAX,
  UUID,
  uniqueViolation,
  validation,
  type SettlementDeps,
} from "./common";

/*
 * Physical exit (F10.3, spec checkout-and-settlement): staff confirm the departure; the stay
 * ends on the exit date, the notice completes, the resident is checked out, the bed turns
 * Cleaning and billing settles the stay's days. Lock order: resident, bed, property (shared),
 * stay, notice, then billing's invoices and number sequence.
 */

export const confirmExitSchema = z.strictObject({
  stayId: idField,
  /** Defaults to today in the property's time zone; earlier only with `stay.backdate`. */
  exitDate: dateField("the exit date").optional(),
  keysReturned: z.boolean({ error: "Say whether the keys were returned." }),
  note: z
    .string()
    .trim()
    .max(REASON_MAX, `Use at most ${REASON_MAX} characters.`)
    .transform((value) => (value === "" ? undefined : value))
    .optional(),
  idempotencyKey: idempotencyKeyField,
});

export interface ConfirmedExit {
  stayId: string;
  exitDate: string;
  /** True when a retry with the same key returned the first result. */
  existing: boolean;
}

/** `[2027-01-01,2027-01-21)` → its bounds. */
function boundsOf(period: string): { start: string; end: string | null } {
  const match = /^[[(](\d{4}-\d{2}-\d{2}),(\d{4}-\d{2}-\d{2})?[)\]]$/.exec(period);
  return { start: match?.[1] ?? "", end: match?.[2] ?? null };
}

/**
 * `confirmExit` (`checkout.manage`, staff only, AC5–AC7): the stay must be checked in and active
 * (`INVALID_TRANSITION`, also for a second exit with another key) and have an active notice
 * (`NOTICE_REQUIRED`). An exit date after today, or on or before the stay's start, is
 * `VALIDATION_FAILED`; before today it needs `stay.backdate` (`BACKDATE_NOT_ALLOWED`). It does
 * not wait for the settlement. The stay ends `[start, exitDate)`; the notice completes; the
 * resident becomes `checked_out`; a `ready` bed becomes `cleaning` (a `maintenance` or `blocked`
 * bed keeps its condition); billing credits days billed after the exit and invoices the days
 * never billed. A retry with the same key returns the first result. Audited as `stay.exited`.
 */
export async function confirmExit(
  ctx: AuthzCtx,
  rawInput: z.input<typeof confirmExitSchema>,
  deps: SettlementDeps = {},
): Promise<ConfirmedExit> {
  const input = confirmExitSchema.parse(rawInput);
  if (authorize(ctx, "checkout.manage") !== "all") throw forbidden();
  if (!UUID.test(input.stayId)) throw notFound();
  const clock = deps.clock ?? systemClock;
  const database = deps.database ?? db();

  const firstResult = () =>
    withTenant(
      ctx,
      async (tx): Promise<ConfirmedExit | null> => {
        const [first] = await tx
          .select()
          .from(stays)
          .where(
            and(eq(stays.orgId, ctx.orgId), eq(stays.exitIdempotencyKey, input.idempotencyKey)),
          );
        if (!first || first.id !== input.stayId) return null;
        authorize(ctx, "checkout.manage", { orgId: ctx.orgId, propertyId: first.propertyId });
        return {
          stayId: first.id,
          exitDate: boundsOf(first.period).end ?? "",
          existing: true,
        };
      },
      database,
    );

  try {
    return await withTenant(
      ctx,
      async (tx): Promise<ConfirmedExit> => {
        const now = clock.now();
        const [seen] = await tx
          .select()
          .from(stays)
          .where(and(eq(stays.id, input.stayId), eq(stays.orgId, ctx.orgId)));
        if (!seen) throw notFound();
        authorize(ctx, "checkout.manage", { orgId: ctx.orgId, propertyId: seen.propertyId });
        const [resident] = await tx
          .select()
          .from(residents)
          .where(and(eq(residents.id, seen.residentId), eq(residents.orgId, ctx.orgId)))
          .for("update");
        if (!resident) throw notFound();

        const [retried] = await tx
          .select()
          .from(stays)
          .where(
            and(eq(stays.orgId, ctx.orgId), eq(stays.exitIdempotencyKey, input.idempotencyKey)),
          );
        if (retried) {
          if (retried.id !== seen.id) {
            throw validation("idempotencyKey", "Reload the page and try again.");
          }
          return {
            stayId: retried.id,
            exitDate: boundsOf(retried.period).end ?? "",
            existing: true,
          };
        }

        const [bed] = await tx.select().from(beds).where(eq(beds.id, seen.bedId)).for("update");
        const [property] = await tx
          .select()
          .from(properties)
          .where(and(eq(properties.id, seen.propertyId), eq(properties.orgId, ctx.orgId)))
          .for("share");
        const [stay] = await tx.select().from(stays).where(eq(stays.id, seen.id)).for("update");
        if (!bed || !property || !stay) throw notFound();

        if (stay.kind !== "stay" || stay.status !== "active" || stay.checkedInAt === null) {
          throw new AppError(
            "INVALID_TRANSITION",
            "Only a resident who is checked in can be moved out.",
          );
        }
        const [notice] = await tx
          .select()
          .from(notices)
          .where(and(eq(notices.stayId, stay.id), eq(notices.status, "active")))
          .for("update");
        if (!notice) {
          throw new AppError(
            "NOTICE_REQUIRED",
            "Record the resident's notice first. You can do it on their behalf from their page.",
          );
        }

        const today = propertyDate(now, property.timezone);
        const exitDate = input.exitDate ?? today;
        const start = boundsOf(stay.period).start;
        if (exitDate > today) {
          throw validation("exitDate", "The exit date can't be in the future.");
        }
        if (exitDate <= start) {
          throw validation(
            "exitDate",
            "The exit date must be after the day the resident moved in.",
          );
        }

        if (exitDate < today && !roleAllows(ctx.role, "stay.backdate")) {
          throw new AppError(
            "BACKDATE_NOT_ALLOWED",
            "Only an owner or admin can confirm an exit with an earlier date.",
          );
        }
        await tx
          .update(stays)
          .set({
            status: "ended",
            period: `[${start},${exitDate})`,
            exitedAt: now,
            exitedBy: ctx.userId,
            keysReturned: input.keysReturned,
            exitIdempotencyKey: input.idempotencyKey,
            updatedAt: now,
          })
          .where(eq(stays.id, stay.id));
        await tx
          .update(notices)
          .set({ status: "completed", completedAt: now })
          .where(eq(notices.id, notice.id));
        await tx
          .update(residents)
          .set({ status: "checked_out", updatedAt: now })
          .where(eq(residents.id, resident.id));
        if (bed.condition === "ready") {
          await tx.update(beds).set({ condition: "cleaning" }).where(eq(beds.id, bed.id));
        }
        const billing = await finalizeEndedStay(
          tx,
          stay.id,
          { userId: ctx.userId, role: ctx.role },
          { now },
        );
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "stay.exited",
          entity: { type: "stay", id: stay.id },
          propertyId: stay.propertyId,
          reason: input.note ?? null,
          before: { status: "active", residentStatus: resident.status },
          after: {
            exitDate,
            keysReturned: input.keysReturned,
            noticeId: notice.id,
            residentId: resident.id,
            bedId: bed.id,
            credits: billing.credits,
            invoices: billing.invoices,
          },
        });
        return { stayId: stay.id, exitDate, existing: false };
      },
      database,
    );
  } catch (error) {
    if (uniqueViolation(error) === "stays_org_exit_idempotency_key") {
      const first = await firstResult();
      if (first) return first;
    }
    throw error;
  }
}
