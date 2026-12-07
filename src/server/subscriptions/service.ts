import "server-only";
import { and, asc, count, eq, isNull } from "drizzle-orm";
import { systemClock, type Clock } from "../adapters/clock";
import { db, type Database } from "../db/client";
import { beds, plans, properties, subscriptions } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { authorize, type AuthzCtx } from "../identity/authorize";
import {
  addDays,
  DEFAULT_TRIAL_DAYS,
  effectiveStatus,
  type StatusDetail,
  type StoredStatus,
} from "./status";

/*
 * Plans, the organisation's subscription and its usage (F17.1). Reads here never refuse a
 * lapsed organisation: it must always be able to see where it stands.
 */

export interface PlanView {
  id: string;
  code: string;
  name: string;
  maxBeds: number;
  maxProperties: number;
  indicativePricePaise: number;
}

export interface SubscriptionView {
  id: string;
  orgId: string;
  plan: PlanView;
  storedStatus: StoredStatus;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  // subscriptions part 2: account closure
  closedAt: Date | null;
  closedBy: string | null;
  purgeAfter: Date | null;
  statusBeforeClosure: "trialing" | "active" | "read_only" | null;
  purgedAt: Date | null;
}

export interface Usage {
  beds: number;
  properties: number;
}

export interface SubscriptionDeps {
  database?: Database;
  clock?: Clock;
  limits?: { GRACE_DAYS: number };
}

export function graceDays(deps: SubscriptionDeps): number {
  return (deps.limits ?? env()).GRACE_DAYS;
}

const planColumns = {
  id: plans.id,
  code: plans.code,
  name: plans.name,
  maxBeds: plans.maxBeds,
  maxProperties: plans.maxProperties,
  indicativePricePaise: plans.indicativePricePaise,
};

/** The seeded plans, cheapest first (RLS-free: plans are global). */
export async function listPlans(database: Database = db()): Promise<PlanView[]> {
  return database.select(planColumns).from(plans).orderBy(asc(plans.sortOrder));
}

/** The organisation's subscription with its plan, in the caller's tenant transaction. */
export async function subscriptionFor(
  tx: Transaction,
  orgId: string,
  lock?: "update",
): Promise<SubscriptionView | null> {
  const query = tx
    .select({
      id: subscriptions.id,
      orgId: subscriptions.orgId,
      storedStatus: subscriptions.status,
      trialEndsAt: subscriptions.trialEndsAt,
      currentPeriodEnd: subscriptions.currentPeriodEnd,
      closedAt: subscriptions.closedAt,
      closedBy: subscriptions.closedBy,
      purgeAfter: subscriptions.purgeAfter,
      statusBeforeClosure: subscriptions.statusBeforeClosure,
      purgedAt: subscriptions.purgedAt,
      plan: planColumns,
    })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .where(eq(subscriptions.orgId, orgId));
  const [row] = lock ? await query.for(lock, { of: subscriptions }) : await query;
  return row ?? null;
}

/** Non-archived beds (in active properties) and active properties of the organisation. */
export async function usage(tx: Transaction, orgId: string): Promise<Usage> {
  const [bedRow] = await tx
    .select({ n: count() })
    .from(beds)
    .innerJoin(properties, eq(properties.id, beds.propertyId))
    .where(and(eq(beds.orgId, orgId), isNull(beds.archivedAt), eq(properties.status, "active")));
  const [propertyRow] = await tx
    .select({ n: count() })
    .from(properties)
    .where(and(eq(properties.orgId, orgId), eq(properties.status, "active")));
  return { beds: bedRow?.n ?? 0, properties: propertyRow?.n ?? 0 };
}

/**
 * A new organisation's trial (sign-up, F17.1): Professional until `now + trialDays`, in the
 * sign-up transaction. The production caller passes `TRIAL_DAYS` from the env module.
 */
export async function createTrialSubscription(
  tx: Transaction,
  orgId: string,
  now: Date,
  trialDays: number = DEFAULT_TRIAL_DAYS,
): Promise<void> {
  const [plan] = await tx
    .select({ id: plans.id })
    .from(plans)
    .where(eq(plans.code, "professional"));
  if (!plan) throw new Error("plans are not seeded");
  await tx.insert(subscriptions).values({
    orgId,
    planId: plan.id,
    status: "trialing",
    trialEndsAt: addDays(now, trialDays),
  });
}

/** The demo organisation's subscription: active on Business, no end date (idempotent). */
export async function ensureDemoSubscription(tx: Transaction, orgId: string): Promise<void> {
  const [plan] = await tx.select({ id: plans.id }).from(plans).where(eq(plans.code, "business"));
  if (!plan) throw new Error("plans are not seeded");
  await tx
    .insert(subscriptions)
    .values({ orgId, planId: plan.id, status: "active" })
    .onConflictDoUpdate({
      target: subscriptions.orgId,
      set: {
        planId: plan.id,
        status: "active",
        trialEndsAt: null,
        currentPeriodEnd: null,
        updatedAt: new Date(),
      },
    });
}

export interface PlanOverview {
  plan: PlanView;
  status: StatusDetail;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  usage: Usage;
}

/**
 * The Plan & usage page's data (owner and admin: `support.open`, a read permission that stays
 * allowed when the organisation is read-only): the plan, the effective status and dates, and
 * the usage against the quota.
 */
export async function planOverview(
  ctx: AuthzCtx,
  deps: SubscriptionDeps = {},
): Promise<PlanOverview> {
  authorize(ctx, "support.open");
  return withTenant(
    ctx,
    async (tx) => {
      const subscription = await subscriptionFor(tx, ctx.orgId);
      if (!subscription) throw new Error("organisation has no subscription");
      return {
        plan: subscription.plan,
        status: effectiveStatus(
          {
            status: subscription.storedStatus,
            trialEndsAt: subscription.trialEndsAt,
            currentPeriodEnd: subscription.currentPeriodEnd,
          },
          (deps.clock ?? systemClock).now(),
          graceDays(deps),
        ),
        trialEndsAt: subscription.trialEndsAt,
        currentPeriodEnd: subscription.currentPeriodEnd,
        usage: await usage(tx, ctx.orgId),
      };
    },
    deps.database ?? db(),
  );
}
