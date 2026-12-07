import Image from "next/image";
import type { ReactNode } from "react";
import { BedBoardExample } from "./bed-board-example";
import { SectionLabel } from "./buttons";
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
        <h3 className="text-3xl leading-tight font-normal tracking-[-0.025em] sm:text-4xl">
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
    <figure className="rounded-[28px] bg-[var(--ld-mint)] p-6 text-[var(--ld-mint-fg)] sm:p-8">
      <figcaption className="flex items-baseline justify-between gap-4">
        <span className="text-lg font-medium">{title}</span>
        <span className="text-[13px] tracking-[0.08em] text-[var(--ld-mint-muted)] uppercase">
          Example
        </span>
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

function Photo({
  src,
  alt,
  width,
  height,
}: {
  src: string;
  alt: string;
  width: number;
  height: number;
}) {
  return (
    <Image
      src={src}
      alt={alt}
      width={width}
      height={height}
      loading="lazy"
      sizes="(min-width: 1280px) 600px, (min-width: 1024px) 45vw, calc(100vw - 40px)"
      className="aspect-[4/3] w-full rounded-[28px] object-cover"
    />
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
        visual={
          <Photo
            src="/landing/resident.webp"
            alt="A resident in a checked shirt smiling and holding a phone on a waterfront promenade"
            width={1600}
            height={1067}
          />
        }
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
        visual={
          <Sample
            title="Invoice, March"
            rows={[
              ["Rent, bed 203-B", "₹7,500"],
              ["Electricity share", "₹320"],
              ["Adjustment", "-₹200"],
              ["Total due", "₹7,620"],
            ]}
          />
        }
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
        visual={
          <Sample
            title="Dues this week"
            rows={[
              ["Paid by UPI", "₹7,620"],
              ["Paid in cash", "₹4,000"],
              ["Part-paid", "₹3,500 of ₹7,500"],
              ["Overdue", "2 residents"],
            ]}
          />
        }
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
        visual={
          <Photo
            src="/landing/dorm.webp"
            alt="A shared hostel room with wooden bunk beds, a fan and a window looking out to the sea"
            width={2400}
            height={1556}
          />
        }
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
          className="mt-4 max-w-[20ch] text-[clamp(2.25rem,5.2vw,4.5rem)] leading-[1.04] font-normal tracking-[-0.03em] text-balance"
        >
          Every part of running a property,{" "}
          <span className="ld-serif">without the spreadsheet.</span>
        </h2>
      </div>
      <div data-reveal className="mt-10">
        <ShowcaseTabs tabs={TABS} />
      </div>
    </section>
  );
}
