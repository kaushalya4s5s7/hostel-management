import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { NOTICE_STATUS_LABELS } from "@/lib/checkout";
import { formatInstant } from "@/lib/dates";
import { formatDay } from "@/lib/stays";
import type { Result } from "@/server/errors";
import type { CheckoutStatus } from "@/server/settlement";
import { RecordNotice, WithdrawNotice } from "./notice-forms";

type Submit = (input: Record<string, unknown>) => Promise<Result<unknown>>;

/**
 * The Checkout panel of a resident's page (F10.1): the notice status and computed exit date,
 * "Record notice" for staff who may manage checkout (the reason is required), and "Withdraw".
 */
export function CheckoutPanel({
  orgSlug,
  status,
  today,
  canManage,
  actions,
}: {
  orgSlug: string;
  status: CheckoutStatus;
  today: string;
  canManage: boolean;
  actions: { submit: Submit; withdraw: Submit };
}) {
  const notice = status.notice;
  const active = notice?.status === "active" ? notice : null;
  return (
    <section aria-labelledby="checkout" className="mt-8">
      <h2 id="checkout" className="font-heading text-xl font-semibold">
        Checkout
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
            {notice.status === "withdrawn" && notice.withdrawalReason ? (
              <p className="break-words text-muted-foreground">
                Withdrawn: {notice.withdrawalReason}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="text-muted-foreground">
            {status.stayId
              ? "No notice has been given."
              : "This resident has no current stay, so there is nothing to check out."}
          </p>
        )}
        {status.stayId ? (
          <p className="mt-4">
            <Link
              href={`/o/${orgSlug}/checkout/${status.stayId}`}
              className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
            >
              Open checkout for this stay
            </Link>
          </p>
        ) : null}
        {canManage && status.stayId && status.computedIfToday && !active ? (
          <div className="mt-4">
            <RecordNotice
              orgSlug={orgSlug}
              stayId={status.stayId}
              today={today}
              computedIfToday={status.computedIfToday}
              submit={actions.submit}
            />
          </div>
        ) : null}
        {canManage && active ? (
          <div className="mt-4">
            <WithdrawNotice orgSlug={orgSlug} noticeId={active.id} submit={actions.withdraw} />
          </div>
        ) : null}
      </div>
    </section>
  );
}
