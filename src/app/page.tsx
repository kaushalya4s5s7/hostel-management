import { landingSans, landingSerif } from "@/components/landing/fonts";
import { Hero } from "@/components/landing/hero";
import "@/components/landing/landing.css";
import { SiteHeader } from "@/components/landing/site-header";
import { demoModeEnabled } from "@/server/identity";

export default function Home() {
  return (
    <div
      className={`landing ${landingSans.variable} ${landingSerif.variable} flex flex-1 flex-col`}
    >
      <SiteHeader demo={demoModeEnabled()} />
      <main id="main-content" tabIndex={-1} className="flex-1 pb-24 outline-none">
        <Hero />
      </main>
    </div>
  );
}
