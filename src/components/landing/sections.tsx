import Image from "next/image";
import { Accordion, type AccordionItem } from "./accordion";
import { Pill, SectionLabel } from "./buttons";

function Heading({
  id,
  label,
  children,
}: {
  id: string;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div data-reveal>
      <SectionLabel>{label}</SectionLabel>
      <h2
        id={id}
        className="mt-4 max-w-[22ch] text-[clamp(2.25rem,5.2vw,4.5rem)] leading-[1.04] font-normal tracking-[-0.03em] text-balance"
      >
        {children}
      </h2>
    </div>
  );
}

const SECTION = "mx-auto w-full max-w-[1280px] scroll-mt-20 px-5 pt-24 sm:px-8 sm:pt-32";

const STEPS = [
  {
    title: "Set up your properties and beds",
    text: "Add a property, its blocks and floors, rooms and beds, and the rate for each room type. Import is not needed: a small hostel is ready in an afternoon.",
  },
  {
    title: "Invite your staff and residents",
    text: "Wardens, accountants and residents each get their own sign-in, and each sees only what their role allows.",
  },
  {
    title: "Bill and collect",
    text: "Rent is invoiced every month. Record what you receive, send receipts, and watch dues fall.",
  },
] as const;

export function HowItWorks() {
  return (
    <section id="how-it-works" aria-labelledby="how-heading" className={SECTION}>
      <Heading id="how-heading" label="How it works">
        Up and running in <span className="ld-serif">three steps.</span>
      </Heading>
      <ol
        data-reveal
        className="mt-12 grid gap-10 border-t border-[var(--ld-line)] pt-10 md:grid-cols-3 md:gap-8"
      >
        {STEPS.map((step, index) => (
          <li key={step.title}>
            <span
              aria-hidden="true"
              className="ld-serif text-6xl leading-none text-[var(--ld-accent)]"
            >
              {index + 1}
            </span>
            <h3 className="mt-5 text-2xl leading-snug font-medium tracking-tight">{step.title}</h3>
            <p className="mt-3 text-base leading-relaxed text-[var(--ld-muted)]">{step.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

const PROMISES: readonly AccordionItem[] = [
  {
    id: "yours",
    title: "Your tenant data is yours",
    body: "Every organisation is isolated twice over: in the application and in the database itself. Another property's data is never reachable, and the export is yours to take.",
  },
  {
    id: "documents",
    title: "Documents stay private",
    body: "Identity documents and agreements are private files, served only to people whose role allows it. We ask for the minimum: Aadhaar is not mandatory.",
  },
  {
    id: "audited",
    title: "Every action is audited",
    body: "Each change records who did it and when, in the same step as the change. Money is kept in an append-only ledger that is never edited.",
  },
  {
    id: "phone",
    title: "Works on any phone",
    body: "The resident portal is built for a phone first: residents see their room, dues and receipts, and raise complaints without installing anything.",
  },
];

export function Promise() {
  return (
    <section id="promise" aria-labelledby="promise-heading" className={SECTION}>
      <Heading id="promise-heading" label="Our promise">
        Built to be trusted <span className="ld-serif">with your records.</span>
      </Heading>
      <div data-reveal className="mt-12 grid gap-10 lg:grid-cols-[1.1fr_1fr] lg:gap-14">
        <Accordion items={PROMISES} defaultOpen />
        <div className="flex flex-col justify-between gap-10 rounded-[28px] bg-[var(--ld-mint)] p-7 text-[var(--ld-mint-fg)] sm:p-10">
          <ul className="flex flex-wrap gap-2" aria-label="What we guard">
            {["Isolated per organisation", "Audit trail", "Private documents", "Phone first"].map(
              (chip) => (
                <li
                  key={chip}
                  className="rounded-full border border-[var(--ld-mint-muted)] px-3.5 py-1 text-[13px] font-medium tracking-wide uppercase"
                >
                  {chip}
                </li>
              ),
            )}
          </ul>
          <div>
            <p
              aria-hidden="true"
              className="ld-serif text-[clamp(6rem,16vw,11rem)] leading-[0.85] text-[var(--ld-accent)]"
            >
              0
            </p>
            <p className="mt-4 max-w-[22rem] text-xl leading-snug tracking-tight">
              double-booked beds. One bed, one active stay, enforced by the database.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

// PRD §12 hypotheses: indicative, not approved.
const PLANS = [
  {
    name: "Free",
    price: "₹0",
    scope: "10 beds, one property",
    note: "Core records and basic rent tracking",
  },
  {
    name: "Starter",
    price: "₹399",
    scope: "50 beds, one property",
    note: "Billing, resident portal, payments, maintenance",
  },
  {
    name: "Professional",
    price: "₹999",
    scope: "200 beds, three properties",
    note: "Staff, utility billing, reporting",
  },
  {
    name: "Business",
    price: "₹2,499",
    scope: "750 beds, ten properties",
    note: "Portfolio reports, approvals, priority support",
  },
] as const;

export function Plans() {
  return (
    <section id="plans" aria-labelledby="plans-heading" className={SECTION}>
      <Heading id="plans-heading" label="Plans">
        Simple plans that <span className="ld-serif">grow with you.</span>
      </Heading>
      <p data-reveal className="mt-5 max-w-[40rem] text-lg text-[var(--ld-muted)]">
        Indicative monthly prices, before any taxes and not final. Security, export and resident
        records are never paywalled, and there is no surprise auto-renewal.
      </p>
      <ul data-reveal className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {PLANS.map((plan) => (
          <li
            key={plan.name}
            className="flex flex-col rounded-[28px] border border-[var(--ld-line)] p-7"
          >
            <h3 className="text-xl font-medium tracking-tight">{plan.name}</h3>
            <p className="mt-6 text-5xl tracking-[-0.03em] text-[var(--ld-accent)]">
              {plan.price}
              <span className="ml-1 text-base tracking-normal text-[var(--ld-muted)]">/ month</span>
            </p>
            <p className="mt-6 font-medium">{plan.scope}</p>
            <p className="mt-2 text-[var(--ld-muted)]">{plan.note}</p>
          </li>
        ))}
      </ul>
      <p data-reveal className="mt-6 text-base text-[var(--ld-muted)]">
        Running an institution or a large group? Per-bed agreements, training and support terms are
        quoted individually.
      </p>
    </section>
  );
}

const FAQ: readonly AccordionItem[] = [
  {
    id: "aadhaar",
    title: "Do I need to collect Aadhaar from residents?",
    body: "No. Collect only the identity details your own policy needs. Aadhaar is not mandatory in the product.",
  },
  {
    id: "export",
    title: "Can I take my data out?",
    body: "Yes. Your records belong to your organisation, and exporting them stays available. It is never held back behind a plan.",
  },
  {
    id: "pay",
    title: "How do residents pay?",
    body: "You record the rent you receive in cash, UPI or bank transfer against each invoice and issue a receipt. Residents see their dues and receipts in the portal on their phone.",
  },
  {
    id: "properties",
    title: "Can I run more than one property?",
    body: "Yes. One organisation can hold several properties, and staff can be limited to the properties they work at. How many depends on the plan.",
  },
  {
    id: "trial",
    title: "Is there a free trial?",
    body: "There is a free plan for small properties, and you can try the product before you commit. Trial terms are not final yet, and nothing renews automatically.",
  },
  {
    id: "support",
    title: "What if I need help?",
    body: "Write to support from inside the product and your message is tracked as a case until it is closed. Paid plans include priority support.",
  },
];

export function Faq() {
  return (
    <section id="faq" aria-labelledby="faq-heading" className={SECTION}>
      <Heading id="faq-heading" label="Frequently asked questions">
        What owners ask <span className="ld-serif">before signing up.</span>
      </Heading>
      <div data-reveal className="mt-12">
        <Accordion items={FAQ} />
      </div>
    </section>
  );
}

export function ClosingCta({ demo }: { demo: boolean }) {
  return (
    <section
      aria-labelledby="cta-heading"
      className="mx-auto w-full max-w-[1280px] px-5 py-24 sm:px-8 sm:py-32"
    >
      <div data-reveal className="relative overflow-hidden rounded-[28px] bg-[#1b1a17]">
        <Image
          src="/landing/study.webp"
          alt="A young man sitting on a lawn beside a tall stack of books"
          width={1600}
          height={1280}
          loading="lazy"
          sizes="(min-width: 1280px) 1216px, calc(100vw - 40px)"
          className="absolute inset-0 size-full object-cover object-[50%_60%]"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/55 to-black/25 lg:bg-gradient-to-r lg:from-black/85 lg:via-black/55 lg:to-black/10"
        />
        <div className="relative flex min-h-[26rem] flex-col justify-end gap-8 p-6 text-white sm:p-10 lg:p-14">
          <h2
            id="cta-heading"
            className="max-w-[16ch] text-[clamp(2.25rem,5.2vw,4.5rem)] leading-[1.04] font-normal tracking-[-0.03em] text-balance"
          >
            Ready to know where <span className="ld-serif">every bed stands?</span>
          </h2>
          <div className="flex flex-wrap gap-3">
            <Pill href="/sign-up" variant="light">
              Get started
            </Pill>
            {demo ? (
              <Pill href="/sign-in" variant="mint">
                Try the demo
              </Pill>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
