import type { ReactNode } from "react";
import { BedGrid } from "@/components/brand/bed-grid";

/**
 * The Overview's welcome banner: a 28px mint panel with the greeting, the organisation's name,
 * one primary action and the bed-grid motif, whose tinted cells fade in once.
 */
export function WelcomeBanner({
  greeting,
  orgName,
  action,
}: {
  greeting: string;
  orgName: string;
  action?: ReactNode;
}) {
  return (
    <section
      aria-label="Welcome"
      className="relative overflow-hidden rounded-banner bg-accent p-6 text-accent-foreground sm:p-10"
    >
      <BedGrid
        animated
        className="absolute inset-y-0 right-0 hidden w-3/5 [mask-image:linear-gradient(to_left,black_20%,transparent)] text-primary/[0.12] sm:block"
        tintA="fill-primary/35"
        tintB="fill-primary/70"
        columns={60}
        rows={30}
        density={0.05}
        seed={11}
      />
      <div className="relative flex max-w-[34rem] flex-col items-start gap-6">
        <div className="flex flex-col gap-2">
          <p className="font-heading text-4xl leading-[1.05] font-semibold tracking-[-0.03em] [overflow-wrap:anywhere] sm:text-5xl lg:text-[3.5rem]">
            {greeting}
          </p>
          <p className="text-base opacity-80">{orgName}</p>
        </div>
        {action}
      </div>
    </section>
  );
}
