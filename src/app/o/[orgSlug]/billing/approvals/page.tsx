import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { CorrectionDecision } from "@/components/billing/correction-decision";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { ageLabel } from "@/lib/maintenance";
import { formatPaise } from "@/lib/money";
import { listPendingCorrections } from "@/server/billing";
import { getPageCtx, roleAllows } from "@/server/identity";
import { orNotFound } from "../../properties/page-guard";
import { approveCorrectionAction, rejectCorrectionAction } from "../actions";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "billing.adjust")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/billing/approvals">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Approvals" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/**
 * Corrections waiting for a second approver (`billing.adjust`, A85): the amount, the invoice,
 * who asked, why and how long ago. Whoever asked can't approve their own.
 */
export default async function ApprovalsPage({
  params,
}: PageProps<"/o/[orgSlug]/billing/approvals">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const pending = await orNotFound(listPendingCorrections(ctx));
  const base = `/o/${ctx.orgSlug}/billing`;
  const now = new Date();
  return (
    <div className="flex max-w-5xl flex-col gap-8">
      <div>
        <Link href={base} className={LINK_CLASS}>
          ← Billing
        </Link>
        <PageHeader
          className="mt-2"
          title="Approvals"
          subtitle="Adjustments and voids at or above the approval amount wait here for a second person."
        />
      </div>
      {pending.length === 0 ? (
        <EmptyState title="Nothing waiting">
          Corrections that need a second approver appear here.
        </EmptyState>
      ) : (
        <div className={tableClasses.panel}>
          <table className={tableClasses.table}>
            <thead className={tableClasses.head}>
              <tr>
                {["Correction", "Invoice", "Asked by", "Reason", "Waiting"].map((heading) => (
                  <th key={heading} scope="col" className={tableClasses.th}>
                    {heading}
                  </th>
                ))}
                <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                  Amount
                </th>
                <th scope="col" className={tableClasses.th}>
                  <span className="sr-only">Decide</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {pending.map((correction) => {
                const label =
                  correction.kind === "void"
                    ? `Void ${correction.invoiceNumber}`
                    : `Adjust ${correction.invoiceNumber}`;
                return (
                  <tr key={correction.id} className={tableClasses.row}>
                    <td className={tableClasses.cell}>
                      {correction.kind === "void" ? "Void" : "Adjustment"}
                    </td>
                    <td className={tableClasses.cell}>
                      <Link
                        href={`${base}/invoices/${correction.invoiceId}`}
                        className={LINK_CLASS}
                      >
                        {correction.invoiceNumber}
                      </Link>
                      <span className="block text-muted-foreground">
                        {correction.residentName} · {correction.propertyName}
                      </span>
                    </td>
                    <td className={tableClasses.cell}>{correction.requestedByName}</td>
                    <td className={`${tableClasses.cell} max-w-64 break-words`}>
                      {correction.reason}
                    </td>
                    <td className={`${tableClasses.cell} whitespace-nowrap`}>
                      {ageLabel(correction.requestedAt, now)}
                    </td>
                    <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                      {formatPaise(correction.amountPaise)}
                    </td>
                    <td className={tableClasses.cell}>
                      <CorrectionDecision
                        orgSlug={ctx.orgSlug}
                        correctionId={correction.id}
                        summary={`${label}: ${formatPaise(correction.amountPaise)}. ${correction.reason}`}
                        approve={approveCorrectionAction}
                        reject={rejectCorrectionAction}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
