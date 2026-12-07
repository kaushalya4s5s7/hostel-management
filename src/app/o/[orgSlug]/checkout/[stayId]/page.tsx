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
import { stayCheckout } from "@/server/settlement";
import { orNotFound } from "../../properties/page-guard";
import { confirmExitAction } from "../actions";

async function load(orgSlug: string, stayId: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "checkout.view")) forbidden();
  const view = await orNotFound(stayCheckout(ctx, { stayId }));
  return { ctx, view };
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
  const { ctx, view } = await load(orgSlug, stayId);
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
    </div>
  );
}
