import {
  ClosingCta,
  Faq,
  HowItWorks,
  Plans,
  Promise as PromiseSection,
} from "@/components/landing/sections";
import { landingSans, landingSerif } from "@/components/landing/fonts";
import { Hero } from "@/components/landing/hero";
import { RevealOnScroll } from "@/components/landing/reveal-on-scroll";
import { Showcase } from "@/components/landing/showcase";
import { SiteFooter } from "@/components/landing/site-footer";
import { SiteHeader } from "@/components/landing/site-header";
import "@/components/landing/landing.css";
import { demoModeEnabled } from "@/server/identity";

export default function Home() {
  const demo = demoModeEnabled();
  return (
    <div
      className={`landing ${landingSans.variable} ${landingSerif.variable} flex flex-1 flex-col`}
    >
      <SiteHeader demo={demo} />
      <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
        <Hero />
        <Showcase />
        <HowItWorks />
        <PromiseSection />
        <Plans />
        <Faq />
        <ClosingCta demo={demo} />
      </main>
      <SiteFooter />
      <RevealOnScroll />
    </div>
  );
}
