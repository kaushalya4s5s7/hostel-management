import "server-only";
import { asc, count, eq, ilike, or } from "drizzle-orm";
import { z } from "zod";
import { systemClock, type Clock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db, type Database } from "../db/client";
import { organizations, plans, subscriptions } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorizePlatform, platformActorRole, type PlatformCtx } from "../identity/platform";
import { subscriptionFor, usage, type PlanView, type Usage } from "../subscriptions/service";
import {
  addDays,
  DEFAULT_GRACE_DAYS,
  effectiveStatus,
  type StatusDetail,
  type StoredStatus,
} from "../subscriptions/status";

/*
 * The platform console's services (F17.1, F17.3; `platform.manage`: platform_admin). They run
 * outside any organisation: the target organisation's subscription is read and changed inside
 * `withTenant({ orgId })` of that organisation, and each change is audited there, with the
 * platform user as actor and the platform role as the actor's role (invariant 6). Another
 * organisation's id that doesn't exist → NOT_FOUND.
 */

export interface ConsoleDeps {
  database?: Database;
  clock?: Clock;
  limits?: { GRACE_DAYS: number; PAGE_SIZE: number; MAX_PAGE_SIZE: number };
}

function resolve(deps: ConsoleDeps) {
  const limits = deps.limits ?? env();
  return {
    database: deps.database ?? db(),
    clock: deps.clock ?? systemClock,
    graceDays: limits.GRACE_DAYS ?? DEFAULT_GRACE_DAYS,
    pageSize: limits.PAGE_SIZE,
    maxPageSize: limits.MAX_PAGE_SIZE,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = "We couldn't find that.";
const orgIdField = z.string().max(64);

function notFound(): never {
  throw new AppError("NOT_FOUND", NOT_FOUND);
}

function fieldError(field: string, message: string): never {
  throw new AppError("VALIDATION_FAILED", "Some fields need attention.", { [field]: [message] });
}

export const consoleQuerySchema = z.strictObject({
  q: z.string().trim().max(100).optional(),
  page: z.number().int().min(1).max(100_000).default(1),
});

export interface ConsoleRow {
  orgId: string;
  name: string;
  slug: string;
  isDemo: boolean;
  plan: PlanView | null;
  storedStatus: StoredStatus | null;
  status: StatusDetail | null;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  usage: Usage | null;
  // subscriptions part 2: account closure
  closedAt: Date | null;
  purgeAfter: Date | null;
  purgedAt: Date | null;
}

export interface ConsolePage {
  rows: ConsoleRow[];
  total: number;
  page: number;
  pageSize: number;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * The organisations with plan, effective status, usage and dates; searchable by name or slug;
 * paged. Each row's subscription and usage are read under that organisation's own tenant.
 */
export async function listOrganisations(
  ctx: PlatformCtx,
  rawQuery: z.input<typeof consoleQuerySchema> = {},
  deps: ConsoleDeps = {},
): Promise<ConsolePage> {
  authorizePlatform(ctx, "platform.manage");
  const query = consoleQuerySchema.parse(rawQuery);
  const { database, clock, graceDays, pageSize } = resolve(deps);
  const needle = query.q ? `%${escapeLike(query.q)}%` : null;
  const where = needle
    ? or(ilike(organizations.name, needle), ilike(organizations.slug, needle))
    : undefined;
  const [totalRow] = await database.select({ n: count() }).from(organizations).where(where);
  const orgs = await database
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      isDemo: organizations.isDemo,
    })
    .from(organizations)
    .where(where)
    .orderBy(asc(organizations.name), asc(organizations.id))
    .limit(pageSize)
    .offset((query.page - 1) * pageSize);

  const now = clock.now();
  const rows: ConsoleRow[] = [];
  // One organisation at a time: a transaction serves exactly one tenant.
  for (const org of orgs) {
    const detail = await withTenant(
      { orgId: org.id },
      async (tx) => {
        const subscription = await subscriptionFor(tx, org.id);
        return subscription ? { subscription, usage: await usage(tx, org.id) } : null;
      },
      database,
    );
    rows.push({
      orgId: org.id,
      name: org.name,
      slug: org.slug,
      isDemo: org.isDemo,
      plan: detail?.subscription.plan ?? null,
      storedStatus: detail?.subscription.storedStatus ?? null,
      status: detail
        ? effectiveStatus(
            {
              status: detail.subscription.storedStatus,
              trialEndsAt: detail.subscription.trialEndsAt,
              currentPeriodEnd: detail.subscription.currentPeriodEnd,
            },
            now,
            graceDays,
          )
        : null,
      trialEndsAt: detail?.subscription.trialEndsAt ?? null,
      currentPeriodEnd: detail?.subscription.currentPeriodEnd ?? null,
      usage: detail?.usage ?? null,
      closedAt: detail?.subscription.closedAt ?? null,
      purgeAfter: detail?.subscription.purgeAfter ?? null,
      purgedAt: detail?.subscription.purgedAt ?? null,
    });
  }
  return { rows, total: totalRow?.n ?? 0, page: query.page, pageSize };
}

/** Runs a change on the target organisation's locked subscription, audited in that tenant. */
async function mutate<T>(
  ctx: PlatformCtx,
  rawOrgId: string,
  deps: ConsoleDeps,
  change: (
    tx: Transaction,
    subscription: NonNullable<Awaited<ReturnType<typeof subscriptionFor>>>,
    now: Date,
  ) => Promise<{
    result: T;
    action: string;
    reason?: string;
    before: unknown;
    after: unknown;
  }>,
): Promise<T> {
  authorizePlatform(ctx, "platform.manage");
  if (!UUID.test(rawOrgId)) notFound();
  const { database, clock } = resolve(deps);
  return withTenant(
    { orgId: rawOrgId },
    async (tx) => {
      const subscription = await subscriptionFor(tx, rawOrgId, "update");
      if (!subscription) notFound();
      const done = await change(tx, subscription, clock.now());
      await recordAudit(tx, {
        orgId: rawOrgId,
        actor: { userId: ctx.userId, role: platformActorRole(ctx) },
        action: done.action,
        entity: { type: "subscription", id: subscription.id },
        reason: done.reason ?? null,
        before: done.before,
        after: done.after,
      });
      return done.result;
    },
    database,
  );
}

function snapshot(s: { plan: { code: string }; storedStatus: StoredStatus } & DatesOf) {
  return {
    plan: s.plan.code,
    status: s.storedStatus,
    trialEndsAt: s.trialEndsAt?.toISOString() ?? null,
    currentPeriodEnd: s.currentPeriodEnd?.toISOString() ?? null,
  };
}
type DatesOf = { trialEndsAt: Date | null; currentPeriodEnd: Date | null };

async function update(
  tx: Transaction,
  orgId: string,
  values: Partial<typeof subscriptions.$inferInsert>,
) {
  await tx
    .update(subscriptions)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(subscriptions.orgId, orgId));
}

export const changePlanSchema = z.strictObject({
  orgId: orgIdField,
  planCode: z.string().trim().min(1).max(40),
});

/**
 * Moves an organisation to another plan. Refused with `PLAN_BELOW_USAGE` while its current
 * usage (beds, properties) exceeds the new plan's quota: nothing is ever deleted to fit.
 */
export async function changePlan(
  ctx: PlatformCtx,
  rawInput: z.input<typeof changePlanSchema>,
  deps: ConsoleDeps = {},
): Promise<{ planCode: string }> {
  const input = changePlanSchema.parse(rawInput);
  return mutate(ctx, input.orgId, deps, async (tx, subscription) => {
    if (subscription.storedStatus === "closed") {
      throw new AppError("INVALID_TRANSITION", "A closed account can't be changed.");
    }
    const [plan] = await tx
      .select({
        id: plans.id,
        code: plans.code,
        maxBeds: plans.maxBeds,
        maxProperties: plans.maxProperties,
        name: plans.name,
      })
      .from(plans)
      .where(eq(plans.code, input.planCode));
    if (!plan) fieldError("planCode", "Choose one of the plans.");
    const used = await usage(tx, input.orgId);
    if (used.beds > plan.maxBeds || used.properties > plan.maxProperties) {
      throw new AppError(
        "PLAN_BELOW_USAGE",
        `${plan.name} allows ${plan.maxBeds} beds and ${plan.maxProperties} properties; this organisation uses ${used.beds} beds and ${used.properties} properties.`,
      );
    }
    const before = snapshot(subscription);
    await update(tx, input.orgId, { planId: plan.id });
    return {
      result: { planCode: plan.code },
      action: "subscription.plan_changed",
      before,
      after: { ...before, plan: plan.code },
    };
  });
}

export const extendTrialSchema = z.strictObject({
  orgId: orgIdField,
  days: z
    .number()
    .int("Use a whole number of days.")
    .min(1, "Use 1 or more.")
    .max(30, "Use 30 or fewer."),
});

/**
 * Extends a trial by `days` (at most 30) counted from the later of the trial's end and now, so
 * extending an expired trial restarts it. Only a trial (or a lapsed one set read-only by hand)
 * can be extended.
 */
export async function extendTrial(
  ctx: PlatformCtx,
  rawInput: z.input<typeof extendTrialSchema>,
  deps: ConsoleDeps = {},
): Promise<{ trialEndsAt: Date }> {
  const input = extendTrialSchema.parse(rawInput);
  return mutate(ctx, input.orgId, deps, async (tx, subscription, now) => {
    if (subscription.storedStatus === "active" || subscription.storedStatus === "closed") {
      throw new AppError("INVALID_TRANSITION", "Only a trial can be extended.");
    }
    const from =
      subscription.trialEndsAt && subscription.trialEndsAt.getTime() > now.getTime()
        ? subscription.trialEndsAt
        : now;
    const trialEndsAt = addDays(from, input.days);
    const before = snapshot(subscription);
    await update(tx, input.orgId, { status: "trialing", trialEndsAt });
    return {
      result: { trialEndsAt },
      action: "subscription.trial_extended",
      before,
      after: { ...before, status: "trialing", trialEndsAt: trialEndsAt.toISOString() },
    };
  });
}

export const recordRenewalSchema = z.strictObject({
  orgId: orgIdField,
  periodEnd: z.coerce.date({ error: "Enter a date." }),
});

/** Records a renewal: `active` until the new period end, which must be in the future. */
export async function recordRenewal(
  ctx: PlatformCtx,
  rawInput: z.input<typeof recordRenewalSchema>,
  deps: ConsoleDeps = {},
): Promise<{ currentPeriodEnd: Date }> {
  const input = recordRenewalSchema.parse(rawInput);
  return mutate(ctx, input.orgId, deps, async (tx, subscription, now) => {
    if (subscription.storedStatus === "closed") {
      throw new AppError("INVALID_TRANSITION", "A closed account can't be renewed.");
    }
    if (input.periodEnd.getTime() <= now.getTime()) {
      fieldError("periodEnd", "Choose a date in the future.");
    }
    const before = snapshot(subscription);
    await update(tx, input.orgId, {
      status: "active",
      currentPeriodEnd: input.periodEnd,
      trialEndsAt: null,
    });
    return {
      result: { currentPeriodEnd: input.periodEnd },
      action: "subscription.renewed",
      before,
      after: {
        ...before,
        status: "active",
        trialEndsAt: null,
        currentPeriodEnd: input.periodEnd.toISOString(),
      },
    };
  });
}

export const SETTABLE_STATUSES = ["trialing", "active", "read_only"] as const;
export const setSubscriptionStatusSchema = z.strictObject({
  orgId: orgIdField,
  status: z.enum(SETTABLE_STATUSES, { error: "Choose a status." }),
  reason: z.string({ error: "Give a reason." }).trim().min(1, "Give a reason.").max(500),
});

/**
 * A manual correction (`trialing`, `active` or `read_only`) with a reason. `closed` is set only
 * by account closure (part 2). `trialing` needs an existing trial end: use `extendTrial`.
 */
export async function setSubscriptionStatus(
  ctx: PlatformCtx,
  rawInput: z.input<typeof setSubscriptionStatusSchema>,
  deps: ConsoleDeps = {},
): Promise<{ status: StoredStatus }> {
  const input = setSubscriptionStatusSchema.parse(rawInput);
  return mutate(ctx, input.orgId, deps, async (tx, subscription) => {
    if (subscription.storedStatus === "closed") {
      throw new AppError("INVALID_TRANSITION", "A closed account can't be changed.");
    }
    if (input.status === "trialing" && !subscription.trialEndsAt) {
      fieldError("status", "This organisation has no trial to resume: extend the trial instead.");
    }
    const before = snapshot(subscription);
    await update(tx, input.orgId, { status: input.status });
    return {
      result: { status: input.status },
      action: "subscription.status_set",
      reason: input.reason,
      before,
      after: { ...before, status: input.status },
    };
  });
}
