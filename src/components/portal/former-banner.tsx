import { addDays } from "@/lib/portal-access";
import { formatDay } from "@/lib/stays";

/**
 * Shown on every portal page while the resident is a former resident (F15.2): when they left
 * and until when they can still see their payments and documents. Text in a status region.
 */
export function FormerBanner({ exitDate, accessUntil }: { exitDate: string; accessUntil: string }) {
  return (
    <p role="status" className="mb-6 rounded-2xl bg-muted px-4 py-3 text-sm sm:px-5">
      <strong className="font-semibold">Checked out.</strong> You checked out on{" "}
      {formatDay(exitDate)}. You can see your payments and documents until{" "}
      {formatDay(addDays(accessUntil, -1))}.
    </p>
  );
}
