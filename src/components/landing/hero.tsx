import Image from "next/image";
import { Pill, SectionLabel } from "./buttons";

export function Hero() {
  return (
    <section
      aria-labelledby="hero-heading"
      className="mx-auto w-full max-w-[1280px] px-5 pt-12 sm:px-8 sm:pt-16"
    >
      <div className="ld-rise">
        <SectionLabel>Hostel and PG operations</SectionLabel>
      </div>
      <h1
        id="hero-heading"
        className="mt-5 max-w-[16ch] text-[clamp(2.5rem,7.2vw,5.5rem)] leading-[1.02] font-normal tracking-[-0.035em] text-balance sm:max-w-[20ch]"
      >
        <span className="ld-rise ld-rise-2 block">Every bed, every resident, every rupee,</span>
        <span className="ld-rise ld-rise-3 ld-serif block">finally in one place.</span>
      </h1>

      <div className="ld-rise ld-rise-4 relative mt-10 min-h-[30rem] overflow-hidden rounded-[28px] bg-[#1b1a17] sm:mt-14 sm:min-h-[34rem] lg:min-h-[38rem]">
        <Image
          src="/landing/hero-room.webp"
          alt="A bunk bed with patterned bedding beside a study desk and a window with green curtains in a PG room"
          width={2400}
          height={1600}
          priority
          sizes="(min-width: 1280px) 1216px, calc(100vw - 40px)"
          className="absolute inset-0 size-full object-cover"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/45 to-black/10 lg:bg-gradient-to-r lg:from-black/80 lg:via-black/40 lg:to-transparent"
        />
        <div className="relative flex min-h-[30rem] flex-col justify-end gap-6 p-6 text-white sm:min-h-[34rem] sm:p-10 lg:min-h-[38rem] lg:max-w-[46rem] lg:p-14">
          <h2 className="text-[clamp(1.75rem,3.6vw,3rem)] leading-[1.08] font-normal tracking-[-0.025em]">
            Know which bed is free, who owes rent and what needs fixing.
          </h2>
          <p className="max-w-[34rem] text-base leading-relaxed text-white/90 sm:text-lg">
            One record for owners, wardens and accountants. Allocate beds, bill monthly rent, record
            payments and settle checkouts, with every change kept in an audit trail.
          </p>
          <ul className="flex flex-wrap gap-2" aria-label="Who it is for">
            {["Hostels", "PGs", "Co-living"].map((chip) => (
              <li
                key={chip}
                className="rounded-full border border-white/60 px-3.5 py-1 text-[13px] font-medium tracking-wide text-white uppercase"
              >
                {chip}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <Pill href="/sign-up" variant="light">
              Get started
            </Pill>
            <a
              href="#features"
              className="px-3 py-2 text-[15px] text-white underline underline-offset-4"
            >
              See what it covers
            </a>
          </div>
        </div>
      </div>
      <p className="mt-4 text-sm text-[var(--ld-muted)]">
        Access is by invitation from your property&apos;s owner, or start your own organisation.
      </p>
    </section>
  );
}
