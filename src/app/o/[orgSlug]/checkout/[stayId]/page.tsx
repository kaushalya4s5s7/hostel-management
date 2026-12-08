import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { ConfirmExit } from "@/components/checkout/confirm-exit";
import { Badge } from "@/components/ui/badge";
import { NOTICE_STATUS_LABELS } from "@/lib/checkout";
import { formatInstant } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/stays";
import { getPageCtx, roleAllows } from "@/server/identity";
import { env } from "@/server/env";
import { settlementForStay, stayCheckout } from "@/server/settlement";
import { orNotFound } from "../../properties/page-guard";
import { RecordRefund } from "@/components/checkout/record-refund";
import { SettlementActions } from "@/components/checkout/settlement-actions";
import { SettlementEditor } from "@/components/checkout/settlement-editor";
import { SETTLEMENT_STATUS_LABELS, EDITABLE_STATUSES } from "@/lib/settlement";
import {
  confirmExitAction,
  approveSettlementAction,
  confirmSettlementEvidenceUploadAction,
  prepareSettlementAction,
  recordRefundAction,
  requestSettlementEvidenceUploadAction,
  returnSettlementAction,
  submitSettlementAction,
} from "../actions";

async function load(orgSlug: string, stayId: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "checkout.view")) forbidden();
  const view = await orNotFound(stayCheckout(ctx, { stayId }));
  const settlement = await settlementForStay(ctx, { stayId });
  return { ctx, view, settlement };
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/checkout/[stayId]">): Promise<Metadata> {
  const { orgSlug, stayId } = await params;
  const { view } = await load(orgSlug, stayId);
  return { title: `Checkout: ${view.residentName}` };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/** One stay's checkout (F10): the notice as given, and "Confirm exit" while the resident is in. */
export default async function StayCheckoutPage({
  params,
}: PageProps<"/o/[orgSlug]/checkout/[stayId]">) {
  const { orgSlug, stayId } = await params;
  const { ctx, view, settlement } = await load(orgSlug, stayId);
  const notice = view.notice;
  const active = notice?.status === "active" ? notice : null;
  const canManage = roleAllows(ctx.role, "checkout.manage");
  const exited = view.status === "ended" && view.exitedAt !== null;
  return (
    <div className="max-w-3xl">
      <Link href={`/o/${ctx.orgSlug}/checkout`} className={LINK_CLASS}>
        ← Checkout
      </Link>
      <h1 className="mt-2 font-heading text-3xl font-semibold">{view.residentName}</h1>
      <p className="mt-1 text-muted-foreground">
        {view.propertyName} · Room {view.room} · {view.bed} · since {formatDay(view.startDate)}
      </p>

      <section aria-labelledby="notice" className="mt-8">
        <h2 id="notice" className="font-heading text-xl font-semibold">
          Notice
        </h2>
        <div className="mt-3 rounded-panel border bg-card p-5 text-sm">
          {notice ? (
            <div className="flex flex-col gap-2">
              <p className="flex flex-wrap items-center gap-2">
                <Badge variant={active ? "secondary" : "outline"}>
                  {NOTICE_STATUS_LABELS[notice.status]}
                </Badge>
                <span className="text-muted-foreground">
                  Given {formatInstant(notice.submittedAt, notice.original.timeZone)}
                  {notice.onBehalf ? ` by staff (${notice.submittedByRole})` : " by the resident"}
                </span>
              </p>
              <p>
                Exit date by policy: <strong>{formatDay(notice.computedExitDate)}</strong>
                {notice.intendedExitDate
                  ? `. The resident plans to leave on ${formatDay(notice.intendedExitDate)}.`
                  : "."}
              </p>
              {notice.reason ? <p className="break-words">Reason: {notice.reason}</p> : null}
            </div>
          ) : (
            <p className="text-muted-foreground">
              No notice has been given. Record one from{" "}
              <Link href={`/o/${ctx.orgSlug}/residents/${view.residentId}`} className="underline">
                the resident&apos;s page
              </Link>{" "}
              before confirming the exit.
            </p>
          )}
        </div>
      </section>

      <section aria-labelledby="exit" className="mt-8">
        <h2 id="exit" className="font-heading text-xl font-semibold">
          Exit
        </h2>
        <div className="mt-3 rounded-panel border bg-card p-5 text-sm">
          {exited ? (
            <div className="flex flex-col gap-2">
              <p>
                Moved out on <strong>{view.endDate ? formatDay(view.endDate) : "—"}</strong>.{" "}
                {view.keysReturned ? "Keys returned." : "Keys not returned."}
              </p>
              {view.invoices.length > 0 ? (
                <div>
                  <p className="text-muted-foreground">Billing written by the exit:</p>
                  <ul className="mt-1 flex flex-col">
                    {view.invoices.map((invoice) => (
                      <li key={invoice.id}>
                        <Link
                          href={`/o/${ctx.orgSlug}/billing/invoices/${invoice.id}`}
                          className={LINK_CLASS}
                        >
                          {invoice.number}
                        </Link>{" "}
                        <span className="text-muted-foreground">
                          {invoice.kind === "adjustment" ? "credit" : invoice.kind} ·{" "}
                          {formatPaise(invoice.totalPaise)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : view.status !== "active" || !view.checkedIn ? (
            <p className="text-muted-foreground">This stay is not current.</p>
          ) : !active ? (
            <p className="text-muted-foreground">
              The exit can be confirmed once the resident&apos;s notice is on record.
            </p>
          ) : canManage ? (
            <ConfirmExit
              orgSlug={ctx.orgSlug}
              stayId={view.stayId}
              today={view.today}
              startDate={view.startDate}
              canBackdate={roleAllows(ctx.role, "stay.backdate")}
              submit={confirmExitAction}
            />
          ) : (
            <p className="text-muted-foreground">Your role can view the exit but not confirm it.</p>
          )}
        </div>
      </section>

      {notice ? (
        <section aria-labelledby="settlement" className="mt-8">
          <h2 id="settlement" className="font-heading text-xl font-semibold">
            Settlement
          </h2>
          <div className="mt-3 flex flex-col gap-4 rounded-panel border bg-card p-5 text-sm">
            {settlement ? (
              <>
                <p>
                  <Badge variant="secondary">{SETTLEMENT_STATUS_LABELS[settlement.status]}</Badge>
                </p>
                <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {(
                    [
                      ["Deposit invoiced", settlement.figures.H],
                      ["Deposit paid", settlement.depositPaidPaise],
                      ["Unpaid deposit cancelled", settlement.paid.unpaidDepositCancelled],
                      ["Deductions", settlement.figures.Q],
                      ["Dues offset", settlement.paid.duesOffsetFromPaid],
                      ["Credit due", settlement.figures.C],
                      ["Refundable", settlement.figures.R],
                      ["Dues still owed", settlement.figures.U],
                    ] as const
                  ).map(([label, value]) => (
                    <div key={label}>
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="font-medium">{formatPaise(value)}</dd>
                    </div>
                  ))}
                </dl>
                {settlement.depositPaidPaise < settlement.figures.H ? (
                  <p className="text-muted-foreground">
                    {formatPaise(settlement.figures.H - settlement.depositPaidPaise)} of the deposit
                    was invoiced but not paid. That invoice is cancelled against the deposit it
                    would have funded: it is not counted as held, as a dues offset or as a refund.
                  </p>
                ) : null}
                {settlement.disputeReason ? (
                  <p className="break-words">Resident&apos;s dispute: {settlement.disputeReason}</p>
                ) : null}
                {settlement.refund ? (
                  <p>
                    Refund of <strong>{formatPaise(settlement.refund.amountPaise)}</strong> recorded
                    ({settlement.refund.method.replace("_", " ")}, paid{" "}
                    {formatDay(settlement.refund.paidOn)}).
                  </p>
                ) : null}
                {settlement.status === "approved" && roleAllows(ctx.role, "settlement.refund") ? (
                  <RecordRefund
                    orgSlug={ctx.orgSlug}
                    settlementId={settlement.id}
                    refundablePaise={settlement.figures.R}
                    today={view.today}
                    submit={recordRefundAction}
                  />
                ) : null}
                {settlement.returnReason && settlement.status === "returned" ? (
                  <p className="break-words">Returned: {settlement.returnReason}</p>
                ) : null}
                <SettlementActions
                  orgSlug={ctx.orgSlug}
                  settlementId={settlement.id}
                  status={settlement.status}
                  refundablePaise={settlement.figures.R}
                  thresholdPaise={env().APPROVAL_THRESHOLD_PAISE}
                  canSubmit={canManage}
                  canApprove={roleAllows(ctx.role, "settlement.approve")}
                  submit={submitSettlementAction}
                  approve={approveSettlementAction}
                  giveBack={returnSettlementAction}
                />
              </>
            ) : (
              <p className="text-muted-foreground">No settlement has been prepared yet.</p>
            )}
            {canManage && (!settlement || EDITABLE_STATUSES.includes(settlement.status)) ? (
              <SettlementEditor
                key={settlement ? `${settlement.id}-${settlement.status}` : "new"}
                orgSlug={ctx.orgSlug}
                stayId={view.stayId}
                settlementId={settlement?.id ?? null}
                initial={{
                  items: settlement?.inspection?.items ?? [],
                  notes: settlement?.inspection?.notes ?? "",
                  deductions: settlement?.deductions ?? [],
                }}
                evidence={settlement?.evidence ?? []}
                shortfallPaise={settlement?.shortfallSuggestionPaise ?? 0}
                needsResponse={settlement?.status === "disputed"}
                maxBytes={env().MAX_UPLOAD_BYTES}
                prepare={prepareSettlementAction}
                request={requestSettlementEvidenceUploadAction}
                confirm={confirmSettlementEvidenceUploadAction}
              />
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}
