import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { invitations, memberships, residents, user } from "../db/schema";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { newInvitationToken } from "../identity/invitation-token";
import type { AuthzCtx } from "../identity/authorize";
import { residentInvitationMail, sendMail } from "../mail";
import {
  authorizeStaff,
  idField,
  loadResident,
  uniqueViolation,
  type ResidentDeps,
} from "./common";

/*
 * Resident invitation (F4.3, spec residents). Reuses the staff-invitation machinery: the same
 * `invitations` table (`role = resident`, a link to the resident), the same token (only the
 * hash stored), the same acceptance (identity/invitations.ts). Re-sending replaces the link.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DEV_ORIGIN = "http://localhost:3000";

export const inviteResidentSchema = z.strictObject({ residentId: idField });

/** One resident invitation email, handed to delivery (the link carries the raw token). */
export interface ResidentInvitationMail {
  to: string;
  orgId: string;
  orgName: string;
  residentName: string;
  link: string;
  demo: boolean;
  validDays: number;
}

export type ResidentInviteCtx = AuthzCtx & { orgName: string; isDemo: boolean };

export interface ResidentInviteDeps extends ResidentDeps {
  deliver?: (mail: ResidentInvitationMail) => Promise<boolean>;
}

async function deliverInvitation(mail: ResidentInvitationMail): Promise<boolean> {
  return sendMail({
    ...residentInvitationMail({
      organizationName: mail.orgName,
      residentName: mail.residentName,
      link: mail.link,
      validDays: mail.validDays,
    }),
    to: mail.to,
    orgId: mail.orgId,
    // ADR-021: invitations to the demo organisation are captured, never sent.
    demo: mail.demo,
  });
}

/**
 * `inviteResident` (`resident.manage`, AC7): emails a link to the resident's address
 * (`NO_CONTACT` without one). A resident who already has an account is `ALREADY_MEMBER`.
 * A pending invitation for this resident is re-sent instead of duplicated: the old link stops
 * working and the address is the resident's current one (so a typo is fixed and re-sent). Moves
 * onboarding from `not_invited` to `invited`. The mail goes out after commit; a delivery failure
 * leaves the invitation in place. Audited as `resident.invited` (one row, also for a re-send).
 */
export async function inviteResident(
  ctx: ResidentInviteCtx,
  rawInput: z.input<typeof inviteResidentSchema>,
  deps: ResidentInviteDeps = {},
): Promise<{ residentId: string; mailed: boolean; resent: boolean }> {
  authorizeStaff(ctx, "resident.manage");
  const { residentId } = inviteResidentSchema.parse(rawInput);
  const limits = { INVITATION_VALID_DAYS: 7, ...(deps.limits ?? env()) };
  const now = (deps.clock ?? systemClock).now();
  const expiresAt = new Date(now.getTime() + limits.INVITATION_VALID_DAYS * DAY_MS);
  const { token, tokenHash } = newInvitationToken(ctx.orgId);
  const database = deps.database ?? db();

  let outcome: { email: string; name: string; resent: boolean };
  try {
    outcome = await withTenant(
      ctx,
      async (tx) => {
        const resident = await loadResident(tx, ctx, "resident.manage", residentId, "update");
        if (!resident.email) {
          throw new AppError(
            "NO_CONTACT",
            "Add an email address to this resident before inviting them.",
            { email: ["Add an email address first."] },
          );
        }
        if (resident.userId) {
          throw new AppError("ALREADY_MEMBER", "This resident already has portal access.");
        }
        const [account] = await tx
          .select({ id: memberships.id })
          .from(memberships)
          .innerJoin(user, eq(user.id, memberships.userId))
          .where(
            and(
              eq(memberships.orgId, ctx.orgId),
              eq(user.email, resident.email),
              eq(memberships.role, "resident"),
              eq(memberships.status, "active"),
            ),
          )
          .limit(1);
        if (account) {
          throw new AppError("ALREADY_MEMBER", "This email already has resident access here.");
        }

        const [pending] = await tx
          .select({ id: invitations.id })
          .from(invitations)
          .where(
            and(
              eq(invitations.orgId, ctx.orgId),
              eq(invitations.residentId, resident.id),
              isNull(invitations.acceptedAt),
              isNull(invitations.revokedAt),
            ),
          )
          .for("update");
        let resent = false;
        if (pending) {
          resent = true;
          await tx
            .update(invitations)
            .set({ tokenHash, expiresAt, email: resident.email })
            .where(eq(invitations.id, pending.id));
        } else {
          await tx.insert(invitations).values({
            orgId: ctx.orgId,
            email: resident.email,
            role: "resident",
            allProperties: true,
            residentId: resident.id,
            tokenHash,
            invitedBy: ctx.userId,
            expiresAt,
            createdAt: now,
          });
        }
        const before = resident.onboardingStatus;
        if (before === "not_invited") {
          await tx
            .update(residents)
            .set({ onboardingStatus: "invited", updatedAt: now })
            .where(and(eq(residents.id, resident.id), eq(residents.orgId, ctx.orgId)));
        }
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "resident.invited",
          entity: { type: "resident", id: resident.id },
          propertyId: resident.preferredPropertyId,
          before: { onboardingStatus: before },
          after: {
            onboardingStatus: before === "not_invited" ? "invited" : before,
            resent,
            expiresAt,
          },
        });
        return { email: resident.email, name: resident.fullName, resent };
      },
      database,
    );
  } catch (error) {
    // Another resident of the organisation has a pending invitation for the same address.
    if (uniqueViolation(error) === "invitations_pending_unique") {
      throw new AppError(
        "CONFLICT",
        "Another resident's invitation is already pending for this email address.",
        { email: ["This email is already invited for another resident."] },
      );
    }
    throw error;
  }

  const origin = invitationOrigin(deps);
  const link = new URL(`/invite/${encodeURIComponent(token)}`, origin).toString();
  const mailed = await (deps.deliver ?? deliverInvitation)({
    to: outcome.email,
    orgId: ctx.orgId,
    orgName: ctx.orgName,
    residentName: outcome.name,
    link,
    demo: ctx.isDemo,
    validDays: limits.INVITATION_VALID_DAYS,
  });
  return { residentId, mailed, resent: outcome.resent };
}

function invitationOrigin(deps: ResidentInviteDeps): string {
  return (
    deps.limits?.BETTER_AUTH_URL ??
    (deps.limits ? DEV_ORIGIN : (env().BETTER_AUTH_URL ?? DEV_ORIGIN))
  );
}
