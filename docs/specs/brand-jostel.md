---
type: spec
feature: brand-jostel
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/brand-jostel/
adrs: [ADR-013]
requirements: [N1, A190, A191, A192, A193, A194, A195]
---

# Spec: Jostel brand, logo and landing polish [added]

## Problem and why now
The product is called "Hostel Management" and presents itself with a nine-cell grid, one typeface
and a landing page that describes instead of showing. The human wants a name (Jostel), a real
logo (also in the browser tab), a premium and specific look built on real photographs and the
product's own vocabulary, a second typeface used sparingly, Sign out visible without scrolling,
and aligned forms.

## Scope
- In: the name; the mark (door, J with a brass terminal) in `WordmarkMark`, `src/app/icon.svg`
  and `src/app/apple-icon.tsx`; Instrument Serif as `font-display` for the wordmark, landing
  hero h1, landing h2s, closing heading and large landing figures only; a `brass` token;
  landing polish (frosted header, hero with a bed-board glass card, photo band, subject motifs,
  one carousel, dark green footer with a cropped "Jostel"); the auth layout (photo panel and a
  frosted form panel); Sign out in the staff header and the portal header; form alignment.
- Out: repo, package, database and env names; the words "hostel" and "PG"; app page redesign;
  AI-generated images; invented customers, numbers or testimonials; glass in the signed-in app.

## Behaviour (what, not how)
- Every user-facing "Hostel Management" reads "Jostel" (title, mail, TOTP issuer, PDFs, README).
- Mark: viewBox 0 0 24 24; door `M4 22V10a8 8 0 0 1 16 0v12z` in the primary colour; a J
  `M14.5 7.5v7.2a3 3 0 0 1-6 0` stroked with the primary-foreground colour; a brass circle
  (cx 8.5, cy 14.6, r 1.55) drawn after the J, the J's terminal. Icon file colours: #1f6b5c,
  #ffffff, #c9a45c on transparent.
- Brass `#9a7b3f` (light) and `#c9a45c` (dark) is for fine details only, never a fill behind
  text or a button; brass text must be aria-hidden or meet 4.5:1.
- Glass only in three places: the landing header, the hero card and the auth form panel.
- Sign out is a visible button at the top right of the staff header and the portal header.

## Acceptance criteria
- AC1: The document title default is "Jostel" and the template "%s | Jostel"; no user-facing
  string in `src/` says "Hostel Management"; mail `PRODUCT` and `TOTP_ISSUER` are "Jostel".
- AC2: `WordmarkMark` renders the door, the J and the brass terminal paths; `/icon.svg` is
  served with the three fixed colours; `Wordmark` renders the mark and the name "Jostel".
- AC3: Instrument Serif is loaded once (root layout) as `--font-display-src`, exposed as
  `font-display`; the landing h1 and h2s use it; no signed-in app file does.
- AC4: `--brass` exists in both themes of `globals.css` and `--ld-brass` in `landing.css`
  with the stated values; brass is never used as `bg-` or button colour.
- AC5: The landing hero keeps "Know which bed is free, who owes rent and what needs fixing."
  and shows one glass card with a bed board and "12 of 16 beds occupied today"-style line
  computed from its data; a photo band of three captioned photographs follows.
- AC6: Sections show their subject (bed board, invoice slip, receipt, ticket timeline, phone
  frame); one carousel "A day with Jostel" has named previous/next buttons, a position
  indicator, no autoplay, scroll-snap, and works at 320 px.
- AC7: The landing header is sticky with a frosted surface (solid fallback); the footer is a
  dark green panel with columns, a brass hairline and a large decorative, aria-hidden "Jostel".
- AC8: Sign out is in the staff header banner and the portal header banner; Profile no longer
  has one; the staff header at 320 px does not overlap the organisation block.
- AC9: Auth pages are two-column from 1024 px (photo panel with wordmark and one line, form on
  a frosted panel), a slim band above below that; form logic, labels and errors unchanged.
- AC10: Light and dark landing and sign-in pass axe (serious and critical) at 320 and 1280 px;
  form rows with hints keep inputs on one line (hints below).

## Edge cases and failure modes
Without JavaScript the carousel is a scrollable strip; reduced motion removes smooth scroll and
animations; `backdrop-filter` unsupported falls back to a solid surface (`@supports`).

## Non-functional
WCAG 2.2 AA, 320 px, light and dark, visible focus. Fonts are self-hosted by next/font (CSP).

## Decisions
Supersedes the "no Instrument Serif, no italics" rule of app-redesign AC1 for the landing's
display face only (one italic line allowed). Design lead decisions 2026-12-07.
