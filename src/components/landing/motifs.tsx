import { Check, CircleDot, Receipt } from "lucide-react";
import type { ReactNode } from "react";
import { bedStateStyle, type BedState } from "@/components/bed-state-badge";
import { cn } from "@/lib/utils";

/*
 * Subject motifs for the landing page (brand-jostel AC5, AC6): each section shows the thing it is
 * about, built from the product's own words. The landing page has no tenant data (it is public),
 * so every value here is illustrative and labelled "Example".
 */

/** Whole rupees with Indian grouping: the examples have no paise. */
function formatPaise(paise: number): string {
  const rupees = Math.abs(paise) / 100;
  return `${paise < 0 ? "-" : ""}₹${rupees.toLocaleString("en-IN")}`;
}

const SLIP =
  "rounded-[20px] border border-[var(--ld-line)] bg-[var(--ld-bg)] p-6 text-[var(--ld-fg)] sm:p-7";

function ExampleTag() {
  return <span className="text-[13px] text-[var(--ld-muted)]">Example</span>;
}

/** One floor: sixteen beds in four rooms. Counts are computed from the data below. */
const FLOOR: readonly { room: string; beds: readonly BedState[] }[] = [
  { room: "201", beds: ["occupied", "occupied", "occupied", "vacant"] },
  { room: "202", beds: ["occupied", "occupied", "occupied", "reserved"] },
  { room: "203", beds: ["occupied", "occupied", "occupied", "cleaning"] },
  { room: "204", beds: ["occupied", "occupied", "occupied", "vacant"] },
];
const LEGEND: readonly BedState[] = ["vacant", "reserved", "occupied", "cleaning"];

export function floorCounts(): { occupied: number; total: number; byState: Map<BedState, number> } {
  const byState = new Map<BedState, number>();
  let total = 0;
  for (const { beds } of FLOOR) {
    for (const bed of beds) {
      byState.set(bed, (byState.get(bed) ?? 0) + 1);
      total += 1;
    }
  }
  return { occupied: byState.get("occupied") ?? 0, total, byState };
}

/**
 * The bed board for one floor. Tiles pair icon and label. `dark` (the default) is white text for
 * a photograph or a dark panel; `light` uses the landing's own text colours, for a slip.
 */
export function FloorBoard({
  className,
  tone = "dark",
}: {
  className?: string;
  tone?: "dark" | "light";
}) {
  const { occupied, total, byState } = floorCounts();
  const quiet = tone === "dark" ? "text-white/85" : "text-[var(--ld-muted)]";
  return (
    <figure className={cn(tone === "dark" ? "text-white" : "text-[var(--ld-fg)]", className)}>
      <figcaption className="flex items-baseline justify-between gap-3">
        <span className="font-heading text-base font-semibold">Second floor</span>
        <span className={cn("text-[13px]", quiet)}>Example</span>
      </figcaption>
      <p className="mt-1 font-heading text-3xl leading-tight">
        {occupied} of {total} beds occupied today
      </p>
      <ul className="mt-4 grid gap-2">
        {FLOOR.map(({ room, beds }) => (
          <li key={room} className="flex items-center gap-3">
            <span className={cn("shrink-0 text-[13px] whitespace-nowrap tabular-nums", quiet)}>
              Room {room}
            </span>
            <ul className="grid flex-1 grid-cols-4 gap-1.5">
              {beds.map((state, index) => {
                const { Icon, className: tileTone, label } = bedStateStyle(state);
                return (
                  <li
                    key={index}
                    aria-label={`Bed ${room}-${"ABCD"[index]}: ${label}`}
                    className={cn("flex h-8 items-center justify-center rounded-lg", tileTone)}
                  >
                    <Icon aria-hidden="true" className="size-4" />
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
      <ul
        className={cn(
          "mt-4 flex flex-wrap gap-x-4 gap-y-1.5 text-[13px]",
          tone === "dark" ? "text-white/90" : "text-[var(--ld-muted)]",
        )}
      >
        {LEGEND.map((state) => {
          const { Icon, label } = bedStateStyle(state);
          return (
            <li key={state} className="flex items-center gap-1.5">
              <Icon aria-hidden="true" className="size-3.5" />
              {label} {byState.get(state) ?? 0}
            </li>
          );
        })}
      </ul>
    </figure>
  );
}

/** An invoice slip: number, period, lines, total. */
export function InvoiceSlip() {
  const lines: readonly (readonly [string, number])[] = [
    ["Rent, bed 203-B", 750000],
    ["Electricity share", 32000],
    ["Adjustment", -20000],
  ];
  const total = lines.reduce((sum, [, amount]) => sum + amount, 0);
  return (
    <figure className={SLIP}>
      <figcaption className="flex items-baseline justify-between gap-4">
        <span className="font-heading text-lg font-semibold">Invoice INV-0312</span>
        <ExampleTag />
      </figcaption>
      <p className="mt-1 text-sm text-[var(--ld-muted)]">March · issued 1 March</p>
      <dl className="mt-5 divide-y divide-[var(--ld-line)]">
        {lines.map(([term, amount]) => (
          <div key={term} className="flex items-baseline justify-between gap-4 py-3">
            <dt className="text-[var(--ld-muted)]">{term}</dt>
            <dd className="font-medium tabular-nums">{formatPaise(amount)}</dd>
          </div>
        ))}
        <div className="flex items-baseline justify-between gap-4 pt-4">
          <dt className="font-medium">Total due</dt>
          <dd className="font-heading text-2xl font-semibold tabular-nums">{formatPaise(total)}</dd>
        </div>
      </dl>
    </figure>
  );
}

/** A receipt with its Paid status. */
export function ReceiptSlip() {
  return (
    <figure className={SLIP}>
      <figcaption className="flex items-baseline justify-between gap-4">
        <span className="flex items-center gap-2 font-heading text-lg font-semibold">
          <Receipt aria-hidden="true" className="size-5 text-[var(--ld-accent)]" />
          Receipt RCT-0187
        </span>
        <ExampleTag />
      </figcaption>
      <p className="mt-1 text-sm text-[var(--ld-muted)]">For invoice INV-0312 · received by UPI</p>
      <p className="mt-6 font-heading text-4xl font-semibold tracking-[-0.03em] tabular-nums">
        {formatPaise(762000)}
      </p>
      <p className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[var(--ld-mint)] px-3 py-1 text-sm font-medium text-[var(--ld-mint-fg)]">
        <Check aria-hidden="true" className="size-4" />
        Paid
      </p>
    </figure>
  );
}

/** A maintenance ticket and its status timeline. */
export function TicketTimeline() {
  const steps: readonly { label: string; when: string; done: boolean }[] = [
    { label: "Raised by resident", when: "Mon, 9:10", done: true },
    { label: "Assigned to Imran", when: "Mon, 10:00", done: true },
    { label: "Fixed", when: "Tue, 4:30", done: true },
    { label: "Confirmed by resident", when: "Waiting", done: false },
  ];
  return (
    <figure className={SLIP}>
      <figcaption className="flex items-baseline justify-between gap-4">
        <span className="font-heading text-lg font-semibold">Ceiling fan, room 203</span>
        <ExampleTag />
      </figcaption>
      <p className="mt-1 text-sm text-[var(--ld-muted)]">Priority: normal</p>
      <ol className="mt-5 grid gap-0">
        {steps.map((step, index) => (
          <li key={step.label} className="relative flex gap-3 pb-5 last:pb-0">
            {index < steps.length - 1 ? (
              <span
                aria-hidden="true"
                className="absolute top-5 bottom-0 left-[9px] w-px bg-[var(--ld-line)]"
              />
            ) : null}
            <span
              aria-hidden="true"
              className={cn(
                "relative mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border",
                step.done
                  ? "border-[var(--ld-accent)] bg-[var(--ld-accent)] text-[var(--ld-accent-fg)]"
                  : "border-[var(--ld-muted)] text-[var(--ld-muted)]",
              )}
            >
              {step.done ? <Check className="size-3" /> : <CircleDot className="size-3" />}
            </span>
            <span className="flex flex-1 flex-wrap items-baseline justify-between gap-x-4">
              <span className="font-medium">{step.label}</span>
              <span className="text-sm text-[var(--ld-muted)]">{step.when}</span>
            </span>
          </li>
        ))}
      </ol>
    </figure>
  );
}

/** A phone-shaped frame around the resident portal's home. */
export function PhoneFrame({ children }: { children?: ReactNode }) {
  return (
    <figure className="mx-auto w-full max-w-[17.5rem] rounded-[2.25rem] border-[6px] border-[var(--ld-fg)] bg-[var(--ld-bg)] p-4 text-[var(--ld-fg)]">
      <div
        aria-hidden="true"
        className="mx-auto mb-3 h-1.5 w-14 rounded-full bg-[var(--ld-line)]"
      />
      <figcaption className="flex items-baseline justify-between gap-3">
        <span className="font-heading text-base font-semibold">Your room</span>
        <ExampleTag />
      </figcaption>
      <p className="mt-1 text-sm text-[var(--ld-muted)]">Bed 203-B · Second floor</p>
      <div className="mt-4 rounded-2xl bg-[var(--ld-mint)] p-4 text-[var(--ld-mint-fg)]">
        <p className="text-[13px] text-[var(--ld-mint-muted)]">Due 5 April</p>
        <p className="mt-1 font-heading text-3xl font-semibold tracking-[-0.03em] tabular-nums">
          {formatPaise(762000)}
        </p>
      </div>
      <ul className="mt-4 grid gap-2 text-sm">
        {["Receipts", "Raise a complaint", "Announcements"].map((item) => (
          <li
            key={item}
            className="flex min-h-10 items-center rounded-xl border border-[var(--ld-line)] px-3"
          >
            {item}
          </li>
        ))}
      </ul>
      {children}
    </figure>
  );
}
