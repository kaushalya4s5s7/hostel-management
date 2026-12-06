import { BedBoardExample } from "@/components/landing/bed-board-example";
import { ThemeSwitch } from "@/components/theme/theme-switch";

// What Phase 1 covers (PRD FR-01…FR-17), in the operator's words.
const CAPABILITIES: readonly { term: string; detail: string }[] = [
  {
    term: "Properties, rooms and beds",
    detail: "Every bed has one state at a time, so a bed is never given to two people.",
  },
  {
    term: "Residents and stays",
    detail: "Reserve a bed, check a resident in, move them between rooms, keep their documents.",
  },
  {
    term: "Monthly billing",
    detail: "Rent invoices once per resident per month; corrections are adjustments, not edits.",
  },
  {
    term: "Payments and ledger",
    detail: "Cash, UPI and bank transfers recorded against invoices, with receipts and dues.",
  },
  {
    term: "Notice and checkout",
    detail: "Notice periods, final settlement and deposit refunds with a second approver.",
  },
  {
    term: "Maintenance",
    detail: "Complaints from residents, assigned to staff and tracked to closure.",
  },
  {
    term: "Resident portal",
    detail: "Residents see their room, dues and receipts, and raise complaints from their phone.",
  },
];

export default function Home() {
  return (
    <>
      <header className="border-b">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-2 sm:px-6">
          <span className="font-heading text-lg font-semibold tracking-tight">
            Hostel Management
          </span>
          <ThemeSwitch />
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
        <section className="mx-auto grid w-full max-w-6xl gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:items-center lg:py-20">
          <div className="max-w-xl">
            <h1 className="font-heading text-4xl leading-tight font-semibold tracking-tight text-balance sm:text-5xl">
              Know which bed is free, who owes rent and what needs fixing.
            </h1>
            <p className="mt-5 text-lg leading-relaxed text-muted-foreground">
              One record for hostel and PG owners, wardens and accountants. Allocate beds, bill
              monthly rent, record payments and settle checkouts, with every change kept in an audit
              trail.
            </p>
            <p className="mt-6 text-sm text-muted-foreground">
              Access is by invitation from your property&apos;s owner.
            </p>
          </div>
          <BedBoardExample />
        </section>

        <section aria-labelledby="capabilities" className="border-t bg-card">
          <div className="mx-auto w-full max-w-6xl px-4 py-12 sm:px-6">
            <h2 id="capabilities" className="font-heading text-2xl font-semibold tracking-tight">
              What it covers
            </h2>
            <dl className="mt-6 grid gap-x-10 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
              {CAPABILITIES.map(({ term, detail }) => (
                <div key={term} className="border-l-2 border-primary pl-4">
                  <dt className="font-semibold">{term}</dt>
                  <dd className="mt-1 text-sm leading-relaxed text-muted-foreground">{detail}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
      </main>

      <footer className="border-t">
        <p className="mx-auto w-full max-w-6xl px-4 py-6 text-sm text-muted-foreground sm:px-6">
          Amounts in rupees, dates in your property&apos;s time zone.
        </p>
      </footer>
    </>
  );
}
