import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatTile } from "@/components/layout/stat-tile";
import { tableClasses } from "@/components/layout/table-classes";
import {
  MatchSettlement,
  ReviewClaim,
  SyncSettlements,
} from "@/components/payments/reconciliation-controls";
import { DEFAULT_TIME_ZONE, propertyDate } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/stays";
import { systemClock } from "@/server/adapters/clock";
import { getPageCtx, roleAllows } from "@/server/identity";
import {
  listMatchCandidates,
  listReconciliation,
  reconciliationCounts,
  RECONCILIATION_KINDS,
  RECONCILIATION_LABELS,
  type ReconciliationKind,
} from "@/server/payments";
import { orNotFound } from "../../properties/page-guard";
import {
  matchProviderSettlementAction,
  reviewPaymentProofAction,
  syncProviderSettlementsAction,
} from "../actions";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "ledger.view")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/payments/reconciliation">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Reconciliation" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";
const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
const DAY_MS = 86_400_000;

/**
 * Reconciliation (F9.2, F9.3, `ledger.view`): a tile and a list for each of the seven kinds of
 * unmatched money. The fetch and match controls need `reconciliation.manage`, the Review dialog
 * `payment.record`. Plain GET links choose the list and the page.
 */
export default async function ReconciliationPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/payments/reconciliation">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const kind: ReconciliationKind = (RECONCILIATION_KINDS as readonly string[]).includes(
    text(query.kind),
  )
    ? (text(query.kind) as ReconciliationKind)
    : "unsettled";
  const pageNumber = Number(text(query.page));
  const [counts, list] = await Promise.all([
    orNotFound(reconciliationCounts(ctx)),
    orNotFound(
      listReconciliation(ctx, {
        kind,
        page: Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : undefined,
      }),
    ),
  ]);
  const base = `/o/${ctx.orgSlug}/payments/reconciliation`;
  const canManage = roleAllows(ctx.role, "reconciliation.manage");
  const canReview = roleAllows(ctx.role, "payment.record");
  const today = propertyDate(systemClock.now(), DEFAULT_TIME_ZONE);
  const weekAgo = propertyDate(
    new Date(systemClock.now().getTime() - 6 * DAY_MS),
    DEFAULT_TIME_ZONE,
  );
  const candidates =
    kind === "unmatched_settlements" && canManage
      ? new Map(
          await Promise.all(
            list.rows.map(
              async (row) =>
                [row.key, await orNotFound(listMatchCandidates(ctx, row.amountPaise))] as const,
            ),
          ),
        )
      : new Map();
  const lastPage = Math.max(1, Math.ceil(list.total / list.pageSize));

  return (
    <div className="flex max-w-6xl flex-col gap-8">
      <div>
        <Link href={`/o/${ctx.orgSlug}/payments`} className={LINK_CLASS}>
          ← Payments
        </Link>
        <PageHeader
          className="mt-2"
          title="Reconciliation"
          subtitle="Money that doesn't match yet: settlements, claims, credit and possible duplicates."
        />
      </div>

      {canManage ? (
        <section aria-labelledby="fetch">
          <h2 id="fetch" className="font-heading text-xl font-semibold">
            Fetch settlements
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Up to 31 days from your payment provider. Rows that match a payment post the provider
            fee.
          </p>
          <div className="mt-3">
            <SyncSettlements
              orgSlug={ctx.orgSlug}
              from={weekAgo}
              to={today}
              max={today}
              sync={syncProviderSettlementsAction}
            />
          </div>
        </section>
      ) : null}

      <section aria-label="Items to reconcile" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {RECONCILIATION_KINDS.map((k) => (
          <Link
            key={k}
            href={`${base}?kind=${k}`}
            aria-current={k === kind ? "true" : undefined}
            className="rounded-panel focus-visible:outline-2"
          >
            <StatTile
              label={RECONCILIATION_LABELS[k].title}
              value={counts[k]}
              className={k === kind ? "border-primary" : undefined}
            />
          </Link>
        ))}
      </section>

      <section aria-labelledby="list">
        <h2 id="list" className="font-heading text-xl font-semibold">
          {RECONCILIATION_LABELS[kind].title}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{RECONCILIATION_LABELS[kind].hint}</p>
        {list.rows.length === 0 ? (
          <EmptyState title="Nothing here" className="mt-6">
            Nothing needs attention in this list.
          </EmptyState>
        ) : (
          <div className={`${tableClasses.panel} mt-4`}>
            <table className={tableClasses.table}>
              <thead className={tableClasses.head}>
                <tr>
                  {["Resident", "Property", "Date", "Detail"].map((heading) => (
                    <th key={heading} scope="col" className={tableClasses.th}>
                      {heading}
                    </th>
                  ))}
                  <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                    Amount
                  </th>
                  <th scope="col" className={tableClasses.th}>
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((row) => (
                  <tr key={row.key} className={tableClasses.row}>
                    <td className={tableClasses.cell}>{row.residentName ?? "—"}</td>
                    <td className={tableClasses.cell}>{row.propertyName ?? "—"}</td>
                    <td className={tableClasses.cell}>{row.on ? formatDay(row.on) : "—"}</td>
                    <td className={tableClasses.cell}>
                      {row.paymentId ? (
                        <Link
                          href={`/o/${ctx.orgSlug}/payments/${row.paymentId}`}
                          className={LINK_CLASS}
                        >
                          {row.detail}
                        </Link>
                      ) : (
                        row.detail
                      )}
                    </td>
                    <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                      {formatPaise(row.amountPaise)}
                    </td>
                    <td className={tableClasses.cell}>
                      {kind === "claims" && canReview && row.paymentId ? (
                        <ReviewClaim
                          orgSlug={ctx.orgSlug}
                          paymentId={row.paymentId}
                          proofDocumentId={row.proofDocumentId}
                          review={reviewPaymentProofAction}
                        />
                      ) : kind === "unmatched_settlements" && canManage && row.settlementId ? (
                        <MatchSettlement
                          orgSlug={ctx.orgSlug}
                          settlementId={row.settlementId}
                          candidates={candidates.get(row.key) ?? []}
                          match={matchProviderSettlementAction}
                        />
                      ) : null}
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
              <Link href={`${base}?kind=${kind}&page=${list.page - 1}`} className={LINK_CLASS}>
                Previous
              </Link>
            ) : null}
            <span className="text-muted-foreground">
              Page {list.page} of {lastPage} · {list.total} items
            </span>
            {list.page < lastPage ? (
              <Link href={`${base}?kind=${kind}&page=${list.page + 1}`} className={LINK_CLASS}>
                Next
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    </div>
  );
}
