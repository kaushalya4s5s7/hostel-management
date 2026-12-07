import type { ReactNode } from "react";
import { BedBoardExample } from "./bed-board-example";
import { SectionLabel } from "./buttons";
import { InvoiceSlip, PhoneFrame, ReceiptSlip, TicketTimeline } from "./motifs";
import { ShowcaseTabs, type ShowcaseTab } from "./showcase-tabs";

function Panel({
  title,
  text,
  points,
  visual,
}: {
  title: string;
  text: string;
  points: readonly string[];
  visual: ReactNode;
}) {
  return (
    <div className="grid items-center gap-8 lg:grid-cols-2 lg:gap-14">
      <div>
        <h3 className="font-heading text-3xl leading-tight font-semibold tracking-[-0.025em] sm:text-4xl">
          {title}
        </h3>
        <p className="mt-4 max-w-[34rem] text-lg leading-relaxed text-[var(--ld-muted)]">{text}</p>
        <ul className="mt-6 grid gap-3 text-base">
          {points.map((point) => (
            <li key={point} className="flex gap-3">
              <span
                aria-hidden="true"
                className="mt-2.5 size-1.5 shrink-0 rounded-full bg-[var(--ld-accent)]"
              />
              {point}
            </li>
          ))}
        </ul>
      </div>
      <div>{visual}</div>
    </div>
  );
}

/** A small illustrative record: the landing page has no tenant data (it is public). */
function Sample({ title, rows }: { title: string; rows: readonly (readonly [string, string])[] }) {
  return (
    <figure className="rounded-[20px] bg-[var(--ld-mint)] p-6 text-[var(--ld-mint-fg)] sm:p-8">
      <figcaption className="flex items-baseline justify-between gap-4">
        <span className="text-lg font-medium">{title}</span>
        <span className="text-[13px] text-[var(--ld-mint-muted)]">Example</span>
      </figcaption>
      <dl className="mt-5 divide-y divide-[var(--ld-mint-muted)]/25">
        {rows.map(([term, detail]) => (
          <div key={term} className="flex items-baseline justify-between gap-4 py-3">
            <dt className="text-[var(--ld-mint-muted)]">{term}</dt>
            <dd className="text-right font-medium tabular-nums">{detail}</dd>
          </div>
        ))}
      </dl>
    </figure>
  );
}

const TABS: readonly ShowcaseTab[] = [
  {
    id: "beds",
    label: "Beds & rooms",
    panel: (
      <Panel
        title="A bed is never given to two people."
        text="Properties, blocks, rooms and beds, each bed in exactly one state at a time. The board shows what is physically there and what you can actually sell."
        points={[
          "Vacant, reserved, occupied, cleaning, maintenance or blocked",
          "One active stay per bed, enforced by the database",
        ]}
        visual={<BedBoardExample />}
      />
    ),
  },
  {
    id: "residents",
    label: "Residents & documents",
    panel: (
      <Panel
        title="Reserve, check in, move, keep the paperwork."
        text="Each resident has a profile, a stay and private documents. Move someone between rooms and the history stays intact."
        points={[
          "Collect only the identity details your policy needs",
          "Documents stay private to your organisation",
        ]}
        visual={<PhoneFrame />}
      />
    ),
  },
  {
    id: "billing",
    label: "Billing",
    panel: (
      <Panel
        title="Rent invoiced once per resident, every month."
        text="Cycle invoices are generated for the period and never change after they are issued. A correction is an adjustment, not an edit."
        points={[
          "One invoice per resident per period",
          "Corrections show as separate adjustment lines",
        ]}
        visual={<InvoiceSlip />}
      />
    ),
  },
  {
    id: "payments",
    label: "Payments & ledger",
    panel: (
      <Panel
        title="Every rupee in, matched to what it paid for."
        text="Record cash, UPI and bank transfers against invoices, issue receipts and see dues at a glance. The ledger only ever grows."
        points={[
          "Amounts are whole paise, never rounded floats",
          "Retrying a payment returns the first result",
        ]}
        visual={<ReceiptSlip />}
      />
    ),
  },
  {
    id: "checkout",
    label: "Checkout & deposits",
    panel: (
      <Panel
        title="A final settlement nobody has to argue about."
        text="Notice periods, dues and damages roll into one settlement. Refunds never exceed what is owed back, and large ones need a second approver."
        points={["Notice date and last day tracked", "One refund per settlement"]}
        visual={
          <Sample
            title="Final settlement"
            rows={[
              ["Deposit held", "₹15,000"],
              ["Unpaid dues", "-₹2,400"],
              ["Damages", "-₹600"],
              ["Refund", "₹12,000"],
            ]}
          />
        }
      />
    ),
  },
  {
    id: "maintenance",
    label: "Maintenance",
    panel: (
      <Panel
        title="Complaints that get closed."
        text="Residents raise a complaint from their phone, the warden assigns it to staff, and it is tracked until the resident confirms it is fixed."
        points={[
          "Priority, assignee and a visible history",
          "Beds under maintenance show on the board",
        ]}
        visual={<TicketTimeline />}
      />
    ),
  },
];

export function Showcase() {
  return (
    <section
      id="features"
      aria-labelledby="features-heading"
      className="mx-auto w-full max-w-[1280px] scroll-mt-20 px-5 pt-24 sm:px-8 sm:pt-32"
    >
      <div data-reveal>
        <SectionLabel>Everything under one roof</SectionLabel>
        <h2
          id="features-heading"
          className="mt-4 max-w-[20ch] font-heading text-[clamp(2.5rem,5.6vw,4.75rem)] leading-[1.02] font-medium tracking-[-0.035em] text-balance"
        >
          Every part of running a property, without the spreadsheet.
        </h2>
        <span aria-hidden="true" className="ld-rule mt-6" />
      </div>
      <div data-reveal className="mt-10">
        <ShowcaseTabs tabs={TABS} />
      </div>
    </section>
  );
}
