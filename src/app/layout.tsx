import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque, Instrument_Sans, Instrument_Serif } from "next/font/google";
import { headers } from "next/headers";
import { connection } from "next/server";
import { ThemeProvider } from "@/components/theme/theme-provider";
import { Toaster } from "@/components/ui/toast";
import { NONCE_HEADER } from "@/lib/security-headers";
import "./globals.css";

// One type system (app-redesign AC1). Self-hosted at build time by next/font: no request to
// Google at runtime (CSP font-src 'self').
const instrumentSans = Instrument_Sans({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-sans-src",
});

const bricolage = Bricolage_Grotesque({
  subsets: ["latin"],
  display: "swap",
  axes: ["opsz"],
  variable: "--font-heading-src",
});

// The display face: the wordmark and the landing page's large type only (brand-jostel AC3).
const instrumentSerif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  display: "swap",
  variable: "--font-display-src",
});

export const metadata: Metadata = {
  title: { default: "Jostel", template: "%s | Jostel" },
  description:
    "Run hostels and PGs from one record: beds, residents, monthly billing, payments, checkout and maintenance.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f8f6" },
    { media: "(prefers-color-scheme: dark)", color: "#0d1210" },
  ],
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Per-request rendering (ADR-019): Next.js can only put the CSP nonce on scripts it renders
  // for this request (AC15).
  await connection();
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;

  return (
    <html
      lang="en-IN"
      // next-themes sets the theme class before React hydrates.
      suppressHydrationWarning
      className={`${instrumentSans.variable} ${bricolage.variable} ${instrumentSerif.variable}`}
    >
      <body className="flex min-h-dvh flex-col">
        <a
          // Every page renders <main id="main-content">.
          href="#main-content"
          className="sr-only z-50 rounded-md bg-primary px-4 py-3 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          Skip to main content
        </a>
        <ThemeProvider nonce={nonce}>
          {children}
          <Toaster />
        </ThemeProvider>
      </body>
    </html>
  );
}
