import Image from "next/image";
import { Accordion, type AccordionItem } from "./accordion";
import { Pill, SectionLabel } from "./buttons";
import { DayCarousel, type DaySlide } from "./day-carousel";
import { FloorBoard, PhoneFrame, ReceiptSlip } from "./motifs";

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
        className="mt-4 max-w-[22ch] font-heading text-[clamp(2.5rem,5.6vw,4.75rem)] leading-[1.02] font-medium tracking-[-0.035em] text-balance"
      >
        {children}
      </h2>
      <span aria-hidden="true" className="ld-rule mt-6" />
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
        Up and running in three steps.
      </Heading>
      <ol
        data-reveal
        className="mt-12 grid gap-10 border-t border-[var(--ld-line)] pt-10 md:grid-cols-3 md:gap-8"
      >
        {STEPS.map((step, index) => (
          <li key={step.title}>
            <span
              aria-hidden="true"
              className="font-heading text-7xl leading-none font-medium text-[var(--ld-brass)]"
            >
              {index + 1}
            </span>
            <h3 className="mt-5 font-heading text-2xl leading-snug font-semibold">{step.title}</h3>
            <p className="mt-3 text-base leading-relaxed text-[var(--ld-muted)]">{step.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Every panel of the day carousel is the same slip: one width, one border, one radius. */
const PANEL_SLIP =
  "w-full max-w-[21rem] rounded-[20px] border border-[var(--ld-line)] bg-[var(--ld-bg)] p-5";

const OWNER_BOARD = (
  <div className={PANEL_SLIP}>
    <FloorBoard tone="light" />
  </div>
);

const DAY: readonly DaySlide[] = [
  {
    id: "owner",
    role: "Owner, in the morning",
    title: "Which beds are free?",
    text: "Open the board and see every bed's state and who owes rent before the first phone call of the day.",
    panel: OWNER_BOARD,
  },
  {
    id: "warden",
    role: "Warden, at midday",
    title: "Rooms and complaints",
    text: "Check a resident in, move someone between rooms and assign the complaint about the fan to whoever is on duty.",
    panel: (
      <Image
        src="/landing/dorm.webp"
        alt="A shared hostel room with wooden bunk beds, a fan and a window looking out to the sea"
        width={1200}
        height={778}
        loading="lazy"
        sizes="(min-width: 1024px) 380px, 90vw"
        className="h-full w-full max-w-[21rem] rounded-[20px] border border-[var(--ld-line)] object-cover"
      />
    ),
  },
  {
    id: "accountant",
    role: "Accountant, in the evening",
    title: "The day's money",
    text: "Record the cash and UPI received against each invoice, issue the receipt and see what is still due.",
    panel: (
      <div className="w-full max-w-[21rem]">
        <ReceiptSlip />
      </div>
    ),
  },
  {
    id: "resident",
    role: "Resident, any time",
    title: "Everything on the phone",
    text: "See the room, the dues and the receipts, and raise a complaint without installing anything.",
    panel: <PhoneFrame />,
  },
];

export function Day() {
  return (
    <section id="day" aria-labelledby="day-heading" className={SECTION}>
      <Heading id="day-heading" label="Four roles, one record">
        A day with Jostel.
      </Heading>
      <div data-reveal className="mt-12">
        <DayCarousel slides={DAY} />
      </div>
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
        Built to be trusted with your records.
      </Heading>
      <div data-reveal className="mt-12 grid gap-10 lg:grid-cols-[1.1fr_1fr] lg:gap-14">
        <Accordion items={PROMISES} defaultOpen />
        <div className="flex flex-col justify-between gap-10 rounded-[28px] bg-[var(--ld-mint)] p-7 text-[var(--ld-mint-fg)] sm:p-10">
          <ul className="flex flex-wrap gap-2" aria-label="What we guard">
            {["Isolated per organisation", "Audit trail", "Private documents", "Phone first"].map(
              (chip) => (
                <li
                  key={chip}
                  className="rounded-full border border-[var(--ld-mint-muted)] px-3.5 py-1 text-[13px] font-medium"
                >
                  {chip}
                </li>
              ),
            )}
          </ul>
          <div>
            <p
              aria-hidden="true"
              className="font-heading text-[clamp(6rem,16vw,11rem)] leading-[0.85] font-medium tracking-[-0.04em] text-[var(--ld-accent)]"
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
        Simple plans that grow with you.
      </Heading>
      <p data-reveal className="mt-5 max-w-[40rem] text-lg text-[var(--ld-muted)]">
        Indicative monthly prices, before any taxes and not final. Security, export and resident
        records are never paywalled, and there is no surprise auto-renewal.
      </p>
      <ul
        data-reveal
        className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-[1.45fr_1fr_1fr_1fr] lg:items-stretch"
      >
        {PLANS.map((plan, index) => (
          <li
            key={plan.name}
            className={`flex flex-col rounded-[20px] border border-[var(--ld-line)] ${
              index === 0 ? "p-8 sm:col-span-2 lg:col-span-1" : "p-6"
            }`}
          >
            <span aria-hidden="true" className="ld-rule" />
            <h3 className="mt-5 font-heading text-xl font-semibold">{plan.name}</h3>
            <p
              className={`mt-6 font-heading leading-none tracking-[-0.02em] text-[var(--ld-accent)] ${
                index === 0 ? "text-7xl" : "text-5xl"
              }`}
            >
              {plan.price}
              <span className="ml-1 font-sans text-base tracking-normal text-[var(--ld-muted)]">
                / month
              </span>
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
        What owners ask before signing up.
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
            className="max-w-[16ch] font-heading text-[clamp(2.5rem,5.6vw,4.75rem)] leading-[1.02] font-medium tracking-[-0.035em] text-balance"
          >
            Ready to know where every bed stands?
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
