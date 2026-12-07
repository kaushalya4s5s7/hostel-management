import { Instrument_Sans, Instrument_Serif } from "next/font/google";

// Landing-only fonts (the app keeps IBM Plex). next/font downloads them at build time and serves
// them from our own origin, so the CSP's `font-src 'self'` holds.
export const landingSans = Instrument_Sans({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-landing-sans",
});

export const landingSerif = Instrument_Serif({
  weight: "400",
  style: "italic",
  subsets: ["latin"],
  display: "swap",
  variable: "--font-landing-serif",
});
