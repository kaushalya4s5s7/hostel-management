import { Lock } from "lucide-react";
import Link from "next/link";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";

const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: DEFAULT_TIME_ZONE });

/**
 * The closed-organisation notice (F17.2, subscriptions part 2) for the management shell
 * (owners) and the resident portal: when it was closed and when its data will be deleted.
 * `reopenHref` is given to owners only. Text, not colour alone; `role="status"`.
 */
export function ClosedNotice({
  orgName,
  closedAt,
  purgeAfter,
  reopenHref,
}: {
  orgName: string;
  closedAt: Date | null;
  purgeAfter: Date | null;
  reopenHref?: string;
}) {
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-2xl bg-muted px-4 py-3 text-sm sm:px-5"
    >
      <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <p>
        <strong className="font-semibold">Closed.</strong> {orgName} was closed
        {closedAt ? ` on ${date.format(closedAt)}` : ""}.{" "}
        {purgeAfter
          ? `Its data will be deleted on ${date.format(purgeAfter)}.`
          : "Its data will be deleted soon."}{" "}
        Everything is read-only until then.{" "}
        {reopenHref ? (
          <Link href={reopenHref} className="font-medium underline underline-offset-2">
            Reopen
          </Link>
        ) : null}
      </p>
    </div>
  );
}
