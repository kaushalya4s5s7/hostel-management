import type { Metadata } from "next";
import { GiveNoticeForm, WithdrawNotice } from "@/components/checkout/notice-forms";
import { Badge } from "@/components/ui/badge";
import { NOTICE_STATUS_LABELS } from "@/lib/checkout";
import { propertyDate, DEFAULT_TIME_ZONE, formatInstant } from "@/lib/dates";
import { formatDay } from "@/lib/stays";
import { getPortalCtx } from "@/server/identity";
import { ownNotice, ownSettlement } from "@/server/settlement";
import { DisputeSettlement } from "@/components/checkout/dispute-settlement";
import { DEDUCTION_CATEGORY_LABELS, SETTLEMENT_STATUS_LABELS } from "@/lib/settlement";
import { formatPaise } from "@/lib/money";
import { disputeSettlementAction, giveNoticeAction, withdrawOwnNoticeAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Moving out" };
}

/**
 * The resident's move-out page (F10.1, F15.1): the notice policy and "Give notice" before a
 * notice, the notice as given (with "Withdraw" for one the resident gave) afterwards.
 */
export default async function PortalCheckoutPage() {
  const ctx = await getPortalCtx();
  const [status, settlement] = await Promise.all([ownNotice(ctx), ownSettlement(ctx)]);
  const notice = status.notice;
  const active = notice?.status === "active" ? notice : null;
  return (
    <>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Moving out</h1>
      {notice ? (
        <section aria-labelledby="notice" className="mt-6 rounded-lg border bg-card p-5">
          <h2 id="notice" className="flex flex-wrap items-center gap-2 text-lg font-semibold">
            Your notice
            <Badge variant={active ? "secondary" : "outline"}>
              {NOTICE_STATUS_LABELS[notice.status]}
            </Badge>
          </h2>
          <dl className="mt-3 grid gap-2 text-sm">
            <div>
              <dt className="text-muted-foreground">Given on</dt>
              <dd>{formatInstant(notice.submittedAt, notice.original.timeZone)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Your exit date, by the notice period</dt>
              <dd className="font-medium">{formatDay(notice.computedExitDate)}</dd>
            </div>
            {notice.intendedExitDate ? (
              <div>
                <dt className="text-muted-foreground">The date you plan to leave</dt>
                <dd>{formatDay(notice.intendedExitDate)}</dd>
              </div>
            ) : null}
            {notice.reason ? (
              <div>
                <dt className="text-muted-foreground">Reason</dt>
                <dd className="break-words">{notice.reason}</dd>
              </div>
            ) : null}
          </dl>
          {notice.onBehalf ? (
            <p className="mt-2 text-sm text-muted-foreground">
              The office recorded this notice for you. Ask them if you want to change it.
            </p>
          ) : null}
          {active && !notice.onBehalf ? (
            <div className="mt-4">
              <WithdrawNotice
                noticeId={active.id}
                submit={withdrawOwnNoticeAction}
                className="min-h-11"
              />
            </div>
          ) : null}
        </section>
      ) : null}
      {settlement ? (
        <section aria-labelledby="settlement" className="mt-6 rounded-lg border bg-card p-5">
          <h2 id="settlement" className="flex flex-wrap items-center gap-2 text-lg font-semibold">
            Your move-out settlement
            <Badge variant="secondary">{SETTLEMENT_STATUS_LABELS[settlement.status]}</Badge>
          </h2>
          <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
            {(
              [
                ["Deposit invoiced", settlement.figures.H],
                ["Deposit paid", settlement.depositPaidPaise],
                ["Unpaid deposit cancelled", settlement.paid.unpaidDepositCancelled],
                ["Deductions", settlement.figures.Q],
                ["Dues taken from the deposit", settlement.paid.duesOffsetFromPaid],
                ["Credit due to you", settlement.figures.C],
                ["Refundable", settlement.figures.R],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-medium">{formatPaise(value)}</dd>
              </div>
            ))}
          </dl>
          {settlement.depositPaidPaise < settlement.figures.H ? (
            <p className="mt-3 text-sm text-muted-foreground">
              {formatPaise(settlement.figures.H - settlement.depositPaidPaise)} of your deposit was
              invoiced but not paid. That invoice is cancelled: it is not counted as held, as dues
              taken from your deposit or as a refund.
            </p>
          ) : null}
          {settlement.deductions.length > 0 ? (
            <ul className="mt-4 flex flex-col gap-1 text-sm">
              {settlement.deductions.map((d) => (
                <li key={d.id} className="break-words">
                  {DEDUCTION_CATEGORY_LABELS[d.category]}: {d.description} (
                  {formatPaise(d.amountPaise)})
                  {d.evidenceDocumentId ? (
                    <>
                      {" "}
                      <a
                        href={`/api/settlement-evidence/${d.evidenceDocumentId}?org=${encodeURIComponent(ctx.orgSlug)}`}
                        className="text-primary underline-offset-4 hover:underline"
                      >
                        Evidence
                      </a>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {settlement.refund ? (
            <p className="mt-4 text-sm">
              Refund recorded: <strong>{formatPaise(settlement.refund.amountPaise)}</strong> (
              {settlement.refund.method.replace("_", " ")}, paid{" "}
              {formatDay(settlement.refund.paidOn)}
              ).
            </p>
          ) : null}
          {settlement.disputeReason ? (
            <p className="mt-4 text-sm break-words">Your dispute: {settlement.disputeReason}</p>
          ) : null}
          {settlement.disputeResponse ? (
            <p className="mt-2 text-sm break-words">
              Office response: {settlement.disputeResponse}
            </p>
          ) : null}
          {settlement.status === "pending_approval" ? (
            <div className="mt-4">
              <DisputeSettlement settlementId={settlement.id} submit={disputeSettlementAction} />
            </div>
          ) : null}
        </section>
      ) : null}
      {!active && status.stayId && status.computedIfToday && status.noticeDays !== null ? (
        <section aria-labelledby="give" className="mt-6">
          <h2 id="give" className="text-lg font-semibold">
            {notice ? "Give a new notice" : "Give notice"}
          </h2>
          <p className="mt-1 mb-4 text-sm text-muted-foreground">
            Tell {ctx.orgName} that you plan to leave. Your notice is saved with today&apos;s date
            and can&apos;t be edited; you can withdraw it and give a new one.
          </p>
          <GiveNoticeForm
            today={propertyDate(new Date(), DEFAULT_TIME_ZONE)}
            computedIfToday={status.computedIfToday}
            noticeDays={status.noticeDays}
            submit={giveNoticeAction}
          />
        </section>
      ) : null}
      {!notice && !status.stayId ? (
        <div className="mt-6 rounded-lg border border-dashed bg-card p-5">
          <p className="font-medium">You have no bed to move out of yet.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Once you have checked in, you can give notice here.
          </p>
        </div>
      ) : null}
    </>
  );
}
