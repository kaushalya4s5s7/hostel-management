import { Badge } from "@/components/ui/badge";
import { formatInstant } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { BILLING_CYCLE_LABELS, formatDay, STAY_STATUS_LABELS } from "@/lib/stays";

/** The part of a stay the history shows (see `StayView`). */
export interface HistoryStay {
  id: string;
  kind: "hold" | "stay";
  status: "active" | "ended" | "cancelled" | "expired";
  phase: "hold" | "expected" | "checked_in";
  propertyName: string;
  roomNumber: string;
  bedCode: string;
  startDate: string;
  endDate: string | null;
  holdExpiresAt: Date | null;
  monthlyRatePaise: number | null;
  depositPaise: number | null;
  billingCycle: "monthly" | "quarterly" | "semester" | "annual" | null;
  billingStart: string | null;
  checkedInAt: Date | null;
  keysIssued: boolean | null;
  backdated: boolean;
  previousStayId: string | null;
  transferReason: string | null;
  cancelReason: string | null;
  cancelledAt: Date | null;
}

const KIND_LABEL = { hold: "Hold", expected: "Expected arrival", checked_in: "Stay" } as const;

function bedName(stay: HistoryStay): string {
  return `${stay.propertyName}, room ${stay.roomNumber}, bed ${stay.bedCode}`;
}

/**
 * Every hold and stay of a resident, newest first (F6.3): where, what kind, its status and
 * dates, the agreed terms, the check-in details, the reason of a cancel or transfer, and a
 * transfer's old and new stay linked. Read-only: the actions live in the Bed panel.
 */
export function StayHistory({ stays }: { stays: readonly HistoryStay[] }) {
  const byId = new Map(stays.map((stay) => [stay.id, stay]));
  const successorOf = new Map(
    stays.filter((stay) => stay.previousStayId).map((stay) => [stay.previousStayId!, stay]),
  );
  return (
    <section aria-labelledby="stays" className="mt-8">
      <h2 id="stays" className="font-heading text-xl font-semibold">
        Stays
      </h2>
      {stays.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No bed has been held or assigned to this resident yet.
        </p>
      ) : (
        <ol className="mt-4 flex flex-col gap-3">
          {stays.map((stay) => {
            const previous = stay.previousStayId ? byId.get(stay.previousStayId) : undefined;
            const next = successorOf.get(stay.id);
            return (
              <li
                key={stay.id}
                id={`stay-${stay.id}`}
                className="rounded-lg border bg-card p-4 text-sm"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{bedName(stay)}</p>
                  <Badge variant="outline">{KIND_LABEL[stay.phase]}</Badge>
                  <Badge variant={stay.status === "active" ? "secondary" : "outline"}>
                    {STAY_STATUS_LABELS[stay.status]}
                  </Badge>
                </div>
                <p className="mt-1 text-muted-foreground">
                  {formatDay(stay.startDate)}
                  {stay.endDate
                    ? ` to ${formatDay(stay.endDate)} (the day they left the bed)`
                    : " onwards"}
                  {stay.phase === "hold" && stay.holdExpiresAt
                    ? `, hold ends ${formatInstant(stay.holdExpiresAt)}`
                    : ""}
                </p>
                {stay.monthlyRatePaise !== null ? (
                  <p className="mt-1">
                    {formatPaise(stay.monthlyRatePaise)} a month, deposit{" "}
                    {formatPaise(stay.depositPaise ?? 0)},{" "}
                    {stay.billingCycle ? BILLING_CYCLE_LABELS[stay.billingCycle].toLowerCase() : ""}{" "}
                    billing
                  </p>
                ) : null}
                {stay.checkedInAt ? (
                  <p className="mt-1">
                    Checked in {formatInstant(stay.checkedInAt)}
                    {stay.backdated && stay.billingStart
                      ? `, backdated to ${formatDay(stay.billingStart)}`
                      : ""}
                    {stay.keysIssued === null
                      ? ""
                      : stay.keysIssued
                        ? ", keys issued"
                        : ", keys not issued"}
                    {stay.billingStart ? `. Billing starts ${formatDay(stay.billingStart)}.` : ""}
                  </p>
                ) : null}
                {stay.status === "cancelled" ? (
                  <p className="mt-1">
                    Cancelled{stay.cancelledAt ? ` ${formatInstant(stay.cancelledAt)}` : ""}
                    {stay.cancelReason ? `: ${stay.cancelReason}` : ""}
                  </p>
                ) : null}
                {previous ? (
                  <p className="mt-1">
                    Transferred from{" "}
                    <a href={`#stay-${previous.id}`} className="underline underline-offset-4">
                      {bedName(previous)}
                    </a>
                    {stay.transferReason ? `: ${stay.transferReason}` : ""}
                  </p>
                ) : null}
                {next ? (
                  <p className="mt-1">
                    Transferred to{" "}
                    <a href={`#stay-${next.id}`} className="underline underline-offset-4">
                      {bedName(next)}
                    </a>
                    {stay.transferReason ? `: ${stay.transferReason}` : ""}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
