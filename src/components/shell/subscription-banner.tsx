import { Clock } from "lucide-react";
import Link from "next/link";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import type { EffectiveStatus } from "@/server/subscriptions/status";

const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: DEFAULT_TIME_ZONE });
const DAY_MS = 86_400_000;

/** Whole days from `now` until `end`, at least 1 while the end is still ahead. */
export function daysLeft(end: Date, now: Date): number {
  return Math.max(1, Math.ceil((end.getTime() - now.getTime()) / DAY_MS));
}

interface Props {
  orgSlug: string;
  status: EffectiveStatus;
  endsAt: Date | null;
  readOnlyFrom: Date | null;
  now: Date;
}

/**
 * The subscription banner of the management shell (F17.3): the trial's days left, the grace
 * period's end ("after this date you can view and export but not change"), and what still works
 * once the organisation is read-only. Text, not colour alone; `role="status"` so screen readers
 * announce it. An active subscription shows nothing.
 */
export function SubscriptionBanner({ orgSlug, status, endsAt, readOnlyFrom, now }: Props) {
  if (status === "active") return null;
  const plan = (
    <Link href={`/o/${orgSlug}/plan`} className="font-medium underline underline-offset-2">
      Plan and usage
    </Link>
  );
  let message: React.ReactNode;
  if (status === "trialing") {
    const days = endsAt ? daysLeft(endsAt, now) : null;
    message = (
      <>
        <strong className="font-semibold">Trial.</strong>{" "}
        {days === null
          ? "Your trial is running."
          : `${days} ${days === 1 ? "day" : "days"} left (ends ${date.format(endsAt!)}).`}{" "}
        See {plan}.
      </>
    );
  } else if (status === "grace") {
    message = (
      <>
        <strong className="font-semibold">Your plan has ended.</strong> You can keep working until{" "}
        {readOnlyFrom ? date.format(readOnlyFrom) : "the end of the grace period"}; after that the
        organisation becomes read-only. See {plan}.
      </>
    );
  } else {
    message = (
      <>
        <strong className="font-semibold">Read-only.</strong> Your plan has lapsed. You can still
        view and export every record, and residents keep their portal; to make changes, renew your
        plan. See {plan}.
      </>
    );
  }
  return (
    <div
      role="status"
      className="flex items-start gap-2 border-b bg-muted px-4 py-2 text-sm sm:px-6 md:px-8"
    >
      <Clock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <p>{message}</p>
    </div>
  );
}

/**
 * Shown to a platform operator acting under an owner's support access grant (F17.3): what they
 * may do and until when. `role="status"`, text only.
 */
export function SupportAccessBanner({ until }: { until: Date }) {
  return (
    <div
      role="status"
      className="flex items-start gap-2 border-b bg-muted px-4 py-2 text-sm sm:px-6 md:px-8"
    >
      <Clock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <p>
        <strong className="font-semibold">Support access (read-only)</strong> until{" "}
        {new Intl.DateTimeFormat("en-IN", {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: DEFAULT_TIME_ZONE,
        }).format(until)}
        . You can view pages; nothing can be changed and identity documents stay hidden.
      </p>
    </div>
  );
}
