import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { getPlatformPageCtx } from "@/server/identity";
import { listPlatformCases, type CaseStatus } from "@/server/support";
import { PageHeader } from "@/components/layout/page-header";

export const metadata: Metadata = { title: "Support cases" };

const date = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});
const LABELS: Record<CaseStatus, string> = {
  open: "Open",
  waiting_on_customer: "Waiting on customer",
  resolved: "Resolved",
};
const FILTERS: readonly { value: CaseStatus | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "open", label: "Open" },
  { value: "waiting_on_customer", label: "Waiting on customer" },
  { value: "resolved", label: "Resolved" },
];

/** Every organisation's support cases (F17.2, `support.case`), filterable by status. */
export default async function PlatformSupportPage({
  searchParams,
}: PageProps<"/platform/support">) {
  const ctx = await getPlatformPageCtx();
  const raw = (await searchParams).status;
  const status = FILTERS.find((f) => f.value === raw && f.value !== "all")?.value as
    CaseStatus | undefined;
  const cases = await listPlatformCases(ctx, { status });
  return (
    <div>
      <PageHeader title="Support cases" />
      <nav aria-label="Filter by status" className="mt-4 flex flex-wrap gap-4 text-sm">
        {FILTERS.map((f) => (
          <Link
            key={f.value}
            href={f.value === "all" ? "/platform/support" : `/platform/support?status=${f.value}`}
            aria-current={(status ?? "all") === f.value ? "page" : undefined}
            className="inline-flex min-h-11 items-center underline-offset-4 hover:underline aria-[current=page]:font-semibold"
          >
            {f.label}
          </Link>
        ))}
      </nav>
      {cases.length === 0 ? (
        <p className="mt-6 text-muted-foreground">No cases.</p>
      ) : (
        <ul className="mt-4 divide-y rounded-panel border">
          {cases.map((item) => (
            <li key={item.id}>
              <Link
                href={`/platform/support/${item.orgId}/${item.id}`}
                className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-muted"
              >
                <span>
                  <span className="font-medium">{item.subject}</span>
                  <br />
                  <span className="text-sm text-muted-foreground">{item.orgName}</span>
                </span>
                <span className="flex items-center gap-3 text-sm text-muted-foreground">
                  <Badge variant="secondary">{LABELS[item.status]}</Badge>
                  {date.format(item.updatedAt)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
