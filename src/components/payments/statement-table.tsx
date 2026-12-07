import Link from "next/link";
import { tableClasses } from "@/components/layout/table-classes";
import { formatInstant } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import type { Statement } from "@/server/payments";

/** Dues as a statement shows them: negative is credit. */
function duesText(paise: number): string {
  return paise < 0 ? `${formatPaise(-paise)} credit` : formatPaise(paise);
}

/**
 * A resident's statement (F9.1): one row per ledger transaction, oldest first, with the change
 * to dues and the running dues; the opening balance of the page on top; dues and deposit held
 * apart. `hrefOf` names where a row's invoice or receipt lives (staff and portal differ).
 */
export function StatementTable({
  statement,
  hrefOf,
  pageHref,
}: {
  statement: Statement;
  hrefOf: (link: { kind: "invoice" | "payment"; id: string }) => string;
  pageHref: (page: number) => string;
}) {
  const lastPage = Math.max(1, Math.ceil(statement.total / statement.pageSize));
  return (
    <div className="flex flex-col gap-6">
      <dl className="grid gap-4 rounded-panel border bg-card p-5 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">Dues</dt>
          <dd className="font-heading text-2xl font-semibold tabular-nums">
            {duesText(statement.duesPaise)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Deposit held (not part of dues)</dt>
          <dd className="font-heading text-2xl font-semibold tabular-nums">
            {formatPaise(statement.depositHeldPaise)}
          </dd>
        </div>
      </dl>

      {statement.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing has been posted yet.</p>
      ) : (
        <div className={tableClasses.panel}>
          <table className={tableClasses.table}>
            <thead className={tableClasses.head}>
              <tr>
                <th scope="col" className={tableClasses.th}>
                  Date
                </th>
                <th scope="col" className={tableClasses.th}>
                  What
                </th>
                <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                  Change
                </th>
                <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                  Dues after
                </th>
              </tr>
            </thead>
            <tbody>
              {statement.page > 1 ? (
                <tr className={tableClasses.row}>
                  <td className={tableClasses.cell} colSpan={3}>
                    Brought forward
                  </td>
                  <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                    {duesText(statement.openingPaise)}
                  </td>
                </tr>
              ) : null}
              {statement.rows.map((row) => (
                <tr
                  key={row.transactionId}
                  id={`tx-${row.transactionId}`}
                  className={tableClasses.row}
                >
                  <td className={tableClasses.cell}>{formatInstant(row.at)}</td>
                  <td className={tableClasses.cell}>
                    {row.link ? (
                      <Link
                        href={hrefOf(row.link)}
                        className="font-medium text-primary underline-offset-4 hover:underline"
                      >
                        {row.description}
                      </Link>
                    ) : (
                      row.description
                    )}
                    {row.reversesTransactionId ? (
                      <a
                        href={`#tx-${row.reversesTransactionId}`}
                        className="block text-muted-foreground underline-offset-4 hover:underline"
                      >
                        Undoes an earlier row
                      </a>
                    ) : null}
                  </td>
                  <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                    {formatPaise(row.changePaise)}
                  </td>
                  <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                    {duesText(row.runningPaise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {lastPage > 1 ? (
        <nav aria-label="Pages" className="flex items-center gap-4 text-sm">
          {statement.page > 1 ? (
            <Link
              href={pageHref(statement.page - 1)}
              className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
            >
              Previous
            </Link>
          ) : null}
          <span className="text-muted-foreground">
            Page {statement.page} of {lastPage}
          </span>
          {statement.page < lastPage ? (
            <Link
              href={pageHref(statement.page + 1)}
              className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
            >
              Next
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
