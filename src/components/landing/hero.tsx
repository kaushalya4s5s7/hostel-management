import Image from "next/image";
import { Pill } from "./buttons";
import { FloorBoard } from "./motifs";

/**
 * The hero: one photograph, the headline in the display face over it and, on the photo, the
 * page's one frosted card: the product's own bed board for one floor (brand-jostel AC5).
 */
export function Hero() {
  return (
    <section
      aria-labelledby="hero-heading"
      className="mx-auto w-full max-w-[1280px] px-5 pt-6 sm:px-8 sm:pt-8"
    >
      <div className="ld-rise relative overflow-hidden rounded-[28px] bg-[#1b1a17]">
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
          className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/50 to-black/25 lg:bg-gradient-to-r lg:from-black/80 lg:via-black/45 lg:to-black/10"
        />
        <div className="relative grid min-h-[44rem] items-end gap-10 p-6 text-white sm:p-10 lg:min-h-[46rem] lg:grid-cols-[1.15fr_0.85fr] lg:items-center lg:p-14">
          <div className="flex flex-col gap-6 pt-16 lg:pt-0">
            <p className="text-sm font-medium text-white/90">Hostel and PG operations</p>
            <h1
              id="hero-heading"
              className="font-heading text-[clamp(2.5rem,5.6vw,4.75rem)] leading-[1.02] font-medium tracking-[-0.035em] text-balance"
            >
              <span className="ld-rise ld-rise-2 block">
                Every bed, every resident, every rupee,
              </span>
              {/* The one serif line of the page: the display face, italic, as its own line. */}
              <span className="ld-rise ld-rise-3 block font-display text-[1.12em] font-normal tracking-[-0.01em] italic">
                finally in one place.
              </span>
            </h1>
            <h2 className="max-w-[34rem] font-sans text-lg leading-snug font-normal tracking-normal sm:text-xl">
              Know which bed is free, who owes rent and what needs fixing.
            </h2>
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
          <div className="ld-glass-card ld-rise ld-rise-4 w-full max-w-[26rem] rounded-[20px] border border-white/20 p-5 sm:p-6 lg:justify-self-end">
            <FloorBoard />
          </div>
        </div>
      </div>
      <p className="mt-4 text-sm text-[var(--ld-muted)]">
        Access is by invitation from your property&apos;s owner, or start your own organisation.
      </p>
    </section>
  );
}
