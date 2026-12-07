import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { ExpenseForm } from "@/components/expenses/expense-form";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { DEFAULT_TIME_ZONE, propertyDate } from "@/lib/dates";
import { systemClock } from "@/server/adapters/clock";
import {
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_CATEGORY_VALUES,
  EXPENSE_MODE_LABELS,
  EXPENSE_MODE_VALUES,
  receiptLimits,
} from "@/server/expenses";
import { getPageCtx } from "@/server/identity";
import { listProperties } from "@/server/inventory";
import { holdsAll } from "@/server/reports";
import { orNotFound } from "../../properties/page-guard";
import {
  confirmExpenseReceiptUploadAction,
  recordExpenseAction,
  requestExpenseReceiptUploadAction,
} from "../actions";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  // `expense.manage` is a write: a support operator never holds it (authorize says so).
  if (ctx.support || !holdsAll(ctx, ["expense.manage"])) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/expenses/new">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Record expense" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/** Record an expense (F11.1, `expense.manage`): the form, with an optional receipt. */
export default async function NewExpensePage({ params }: PageProps<"/o/[orgSlug]/expenses/new">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const { properties } = await orNotFound(listProperties(ctx));
  const active = properties.filter((property) => property.status === "active");

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <div>
        <Link href={`/o/${ctx.orgSlug}/expenses`} className={LINK_CLASS}>
          ← Expenses
        </Link>
        <PageHeader
          className="mt-2"
          title="Record expense"
          subtitle="What was spent for a property. An expense can't be edited later: void it and record a new one."
        />
      </div>
      {active.length === 0 ? (
        <EmptyState title="No property to record against">
          Add a property first; every expense belongs to one.
        </EmptyState>
      ) : (
        <ExpenseForm
          orgSlug={ctx.orgSlug}
          properties={active.map((property) => ({
            value: property.id,
            label: `${property.name} (${property.code})`,
          }))}
          categories={EXPENSE_CATEGORY_VALUES.map((value) => ({
            value,
            label: EXPENSE_CATEGORY_LABELS[value],
          }))}
          modes={EXPENSE_MODE_VALUES.map((value) => ({
            value,
            label: EXPENSE_MODE_LABELS[value],
          }))}
          today={propertyDate(systemClock.now(), DEFAULT_TIME_ZONE)}
          maxBytes={receiptLimits().maxBytes}
          record={recordExpenseAction}
          receipt={{
            request: requestExpenseReceiptUploadAction,
            confirm: confirmExpenseReceiptUploadAction,
          }}
        />
      )}
    </div>
  );
}
