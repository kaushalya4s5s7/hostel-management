import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatTile } from "@/components/layout/stat-tile";
import { tableClasses } from "@/components/layout/table-classes";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NOTICE_STATUS_LABELS, NOTICE_STATUSES } from "@/lib/checkout";
import { formatInstant } from "@/lib/dates";
import { formatDay } from "@/lib/stays";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listProperties } from "@/server/inventory";
import {
  checkoutTiles,
  listNotices,
  listSettlements,
  refundsToRecord,
  waitingForApproval,
} from "@/server/settlement";
import { SETTLEMENT_STATUSES, SETTLEMENT_STATUS_LABELS } from "@/lib/settlement";
import { formatPaise } from "@/lib/money";
import { orNotFound } from "../properties/page-guard";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "checkout.view")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/checkout">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Checkout" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";
const SELECT_CLASS =
  "h-11 w-full min-w-0 rounded-xl border border-input bg-card px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 md:text-sm";

type SearchParams = Record<string, string | string[] | undefined>;
const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
const FILTER_KEYS = ["property", "status", "resident", "settlementStatus"];

function pageHref(base: string, params: SearchParams, page: number): string {
  const next = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = text(params[key]);
    if (value) next.set(key, value);
  }
  if (page > 1) next.set("page", String(page));
  const query = next.toString();
  return query ? `${base}?${query}` : base;
}

/**
 * Checkout (F10, `checkout.view`): the tile of active notices and the notices list, soonest exit
 * first, with filters in the URL, 20 to a page. Plain GET links, so it works without JavaScript.
 * Maintenance gets the 403 page.
 */
export default async function CheckoutPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/checkout">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const { properties } = await orNotFound(listProperties(ctx));
  const pageNumber = Number(text(query.page));
  const statusValue = text(query.status);
  const status =
    statusValue === "all" ? "all" : NOTICE_STATUSES.find((value) => value === statusValue);
  const settlementStatus = SETTLEMENT_STATUSES.find(
    (value) => value === text(query.settlementStatus),
  );
  const [tiles, waiting, toRefund, settlementList, list] = await Promise.all([
    orNotFound(checkoutTiles(ctx)),
    orNotFound(waitingForApproval(ctx)),
    orNotFound(refundsToRecord(ctx)),
    orNotFound(
      listSettlements(ctx, {
        propertyId: properties.find((p) => p.id === text(query.property))?.id,
        status: settlementStatus,
      }),
    ),
    orNotFound(
      listNotices(ctx, {
        propertyId: properties.find((p) => p.id === text(query.property))?.id,
        status,
        search: text(query.resident) || undefined,
        page: Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : undefined,
      }),
    ),
  ]);
  const base = `/o/${ctx.orgSlug}/checkout`;
  const filtered = FILTER_KEYS.some((key) => text(query[key]));
  const lastPage = Math.max(1, Math.ceil(list.total / list.pageSize));

  return (
    <div className="flex max-w-6xl flex-col gap-10">
      <PageHeader
        title="Checkout"
        subtitle={`Notices to leave at ${ctx.orgName}. Record a notice from the resident's page.`}
      />

      <section aria-label="Overview" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Active notices" value={tiles.activeNotices} />
        <StatTile label="Exits due in 7 days" value={tiles.exitsDue} />
        <StatTile label="Waiting for approval" value={waiting} />
        <StatTile label="Refunds to record" value={toRefund} />
      </section>

      <section aria-labelledby="notices">
        <h2 id="notices" className="font-heading text-xl font-semibold">
          Notices
        </h2>
        <form
          method="get"
          className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-[repeat(3,1fr)_auto] lg:items-end"
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor="property">Property</Label>
            <select
              id="property"
              name="property"
              defaultValue={text(query.property)}
              className={SELECT_CLASS}
            >
              <option value="">All properties</option>
              {properties.map((property) => (
                <option key={property.id} value={property.id}>
                  {property.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="status">Status</Label>
            <select id="status" name="status" defaultValue={statusValue} className={SELECT_CLASS}>
              <option value="">Notice given</option>
              {NOTICE_STATUSES.filter((value) => value !== "active").map((value) => (
                <option key={value} value={value}>
                  {NOTICE_STATUS_LABELS[value]}
                </option>
              ))}
              <option value="all">All</option>
            </select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="resident">Resident</Label>
            <input
              id="resident"
              name="resident"
              type="search"
              defaultValue={text(query.resident)}
              className={SELECT_CLASS}
            />
          </div>
          <button type="submit" className={buttonVariants({ variant: "secondary" })}>
            Apply
          </button>
        </form>

        {list.notices.length === 0 ? (
          <EmptyState title={filtered ? "No notices match" : "No notices yet"} className="mt-6">
            {filtered
              ? "Try different filters or clear them."
              : "When a resident gives notice in the portal, or you record one on their page, it appears here with their exit date."}
          </EmptyState>
        ) : (
          <div className={`${tableClasses.panel} mt-6`}>
            <table className={tableClasses.table}>
              <thead className={tableClasses.head}>
                <tr>
                  {[
                    "Resident",
                    "Where",
                    "Given",
                    "Exit date by policy",
                    "Plans to leave",
                    "Status",
                  ].map((heading) => (
                    <th key={heading} scope="col" className={tableClasses.th}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.notices.map((notice) => (
                  <tr key={notice.id} className={tableClasses.row}>
                    <td className={tableClasses.cell}>
                      <Link
                        href={`/o/${ctx.orgSlug}/checkout/${notice.stayId}`}
                        className={LINK_CLASS}
                      >
                        {notice.residentName}
                      </Link>
                    </td>
                    <td className={tableClasses.cell}>
                      {notice.propertyName} · Room {notice.roomNumber} · {notice.bedCode}
                    </td>
                    <td className={tableClasses.cell}>
                      {formatInstant(notice.submittedAt)}
                      {notice.onBehalf ? (
                        <span className="block text-muted-foreground">Recorded by staff</span>
                      ) : null}
                    </td>
                    <td className={tableClasses.cell}>{formatDay(notice.computedExitDate)}</td>
                    <td className={tableClasses.cell}>
                      {notice.intendedExitDate ? formatDay(notice.intendedExitDate) : "—"}
                    </td>
                    <td className={tableClasses.cell}>
                      <Badge variant={notice.status === "active" ? "secondary" : "outline"}>
                        {NOTICE_STATUS_LABELS[notice.status]}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {lastPage > 1 ? (
          <nav aria-label="Pages" className="mt-6 flex items-center gap-4 text-sm">
            {list.page > 1 ? (
              <Link href={pageHref(base, query, list.page - 1)} className={LINK_CLASS}>
                Previous
              </Link>
            ) : null}
            <span className="text-muted-foreground">
              Page {list.page} of {lastPage} · {list.total} notices
            </span>
            {list.page < lastPage ? (
              <Link href={pageHref(base, query, list.page + 1)} className={LINK_CLASS}>
                Next
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>

      <section aria-labelledby="settlements">
        <h2 id="settlements" className="font-heading text-xl font-semibold">
          Settlements
        </h2>
        <form method="get" className="mt-4 flex flex-wrap items-end gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="settlementStatus">Status</Label>
            <select
              id="settlementStatus"
              name="settlementStatus"
              defaultValue={text(query.settlementStatus)}
              className={SELECT_CLASS}
            >
              <option value="">All except cancelled</option>
              {SETTLEMENT_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {SETTLEMENT_STATUS_LABELS[value]}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className={buttonVariants({ variant: "secondary" })}>
            Apply
          </button>
        </form>
        {settlementList.settlements.length === 0 ? (
          <EmptyState title="No settlements yet" className="mt-6">
            Prepare a settlement from a resident&apos;s checkout page once they have given notice.
          </EmptyState>
        ) : (
          <div className={`${tableClasses.panel} mt-6`}>
            <table className={tableClasses.table}>
              <thead className={tableClasses.head}>
                <tr>
                  {["Resident", "Property", "Status", "Refundable"].map((heading) => (
                    <th key={heading} scope="col" className={tableClasses.th}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {settlementList.settlements.map((row) => (
                  <tr key={row.id} className={tableClasses.row}>
                    <td className={tableClasses.cell}>
                      <Link
                        href={`/o/${ctx.orgSlug}/checkout/${row.stayId}`}
                        className={LINK_CLASS}
                      >
                        {row.residentName}
                      </Link>
                    </td>
                    <td className={tableClasses.cell}>{row.propertyName}</td>
                    <td className={tableClasses.cell}>
                      <Badge variant="secondary">{SETTLEMENT_STATUS_LABELS[row.status]}</Badge>
                    </td>
                    <td className={tableClasses.cell}>
                      {row.refundablePaise === null ? "—" : formatPaise(row.refundablePaise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
