import type { Metadata, Viewport } from "next";
import { IBM_Plex_Sans, IBM_Plex_Sans_Condensed } from "next/font/google";
import { headers } from "next/headers";
import { connection } from "next/server";
import { ThemeProvider } from "@/components/theme/theme-provider";
import { Toaster } from "@/components/ui/toast";
import { NONCE_HEADER } from "@/lib/security-headers";
import "./globals.css";

// Self-hosted at build time by next/font: no request to Google at runtime (CSP font-src 'self').
const plexSans = IBM_Plex_Sans({
  weight: "variable",
  subsets: ["latin"],
  variable: "--font-plex-sans",
});

const plexCondensed = IBM_Plex_Sans_Condensed({
  weight: ["500", "600"],
  subsets: ["latin"],
  variable: "--font-plex-condensed",
});

export const metadata: Metadata = {
  title: { default: "Hostel Management", template: "%s | Hostel Management" },
  description:
    "Run hostels and PGs from one record: beds, residents, monthly billing, payments, checkout and maintenance.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f8fa" },
    { media: "(prefers-color-scheme: dark)", color: "#10161d" },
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
      className={`${plexSans.variable} ${plexCondensed.variable}`}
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
