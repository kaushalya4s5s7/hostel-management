---
type: spec
feature: landing-redesign
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/landing-redesign/
adrs: [ADR-019]
requirements: [N1, N13]
---

# Spec: Landing page redesign [added]

## Problem and why now
The public landing page (`/`) is a plain foundation placeholder. Evaluators and prospective
operators judge the product from it first. The human wants a premium, sleek, minimal page that
takes close inspiration from the reference screenshots in `design-reference/` (a
vacation-rental SaaS site), adapted to an Indian hostel/PG operations product.

## Scope
- **In:**
  - the `/` page only: header, hero, a feature showcase, how it works, a promise and support
    block, plans, FAQ, a closing call to action, and the footer;
  - landing-only fonts, images and motion.
- **Out (explicitly):**
  - the app shells, design tokens in `globals.css`, root `layout.tsx` and `src/components/ui/**`
    (shared with the app, owned by other tracks; landing styles live in landing files);
  - any new route besides `/`;
  - analytics, chat widgets and newsletter sign-up;
  - copying the reference site's brand, logo, words or photos.

## Design direction (from the references, made our own)
- **Typography:**
  - a geometric grotesk for headlines and body (Instrument Sans), with an italic serif
    (Instrument Serif) used only for the one or two words a headline turns on;
  - big, left-aligned headlines (clamp ≈ 40 → 88 px), tight tracking, generous line height
    for body;
  - small all-caps section labels as in the references.
  - Fonts are self-hosted by `next/font` and scoped to the landing wrapper.
- **Colour:**
  - white page, near-black text;
  - one calm accent family: deep teal for primary actions and big numbers, pale mint for pill
    buttons and the promise card;
  - a warm off-white footer.
  - All text ≥ 4.5:1 (body) / 3:1 (≥ 24 px).
  - Dark mode follows the app theme with the same contrast rules.
- **Shapes:**
  - pill buttons;
  - large rounded (≈ 28 px) image panels with soft overlay text;
  - hairline dividers for accordions;
  - outline chips for tags.
- **Layout:** a 12-column grid, max width ≈ 1280 px, generous whitespace, consistent left
  alignment edge across sections, and a single column at 320 px with no sideways scroll.
- **Motion:** soft and minimal, one orchestrated moment:
  - headline lines fade and rise 8–12 px on load, staggered;
  - sections reveal once on scroll (IntersectionObserver, CSS transitions, no animation
    library);
  - hover only on interactive items;
  - everything off under `prefers-reduced-motion`.
- **Images:**
  - 3–5 real photographs of Indian hostel/PG/co-living life (rooms, residents, a warden at
    work), under the Unsplash License, downloaded into `public/landing/`;
  - served with `next/image` (WebP/AVIF, sizes, LCP image `priority`);
  - meaningful `alt` text;
  - credits recorded in `docs/design/landing-credits.md`.

## Content (our own words, true to the product)
- **Header:**
  - wordmark;
  - anchors: Features, How it works, Plans, FAQ;
  - "Sign in" and a pill "Get started" (→ `/sign-up`);
  - "Try the demo" → `/sign-in` when demo mode is on.
  - Sticky with a hairline border; a disclosure menu at < 768 px.
- **Hero:**
  - a label ("Hostel and PG operations");
  - a two-line headline with one italic-serif phrase, for example "Every bed, every resident,
    every rupee — *finally in one place.*";
  - a large rounded photo panel with a short paragraph and a pill call to action over a soft
    gradient.
- **Feature showcase:** tabs (keyboard-operable, `role="tablist"`) for Beds & rooms,
  Residents & documents, Billing, Payments & ledger, Checkout & deposits, Maintenance. Each
  tab has a short paragraph and an image or the existing bed-board example.
- **How it works:** three steps: set up properties and beds, invite staff and residents, bill
  and collect. This is a real sequence, so it is numbered.
- **Promise block** (as the references' support section):
  - an accordion on the left (Tenant data is yours; Private documents; Every action is
    audited; Works on any phone);
  - a mint card on the right with chips and one big number ("1 bed, 1 resident" or "0 double
    bookings").
- **Plans:**
  - the four plans from PRD §12 as "indicative" pricing (Free, Starter, Professional,
    Business);
  - quotas (beds/properties);
  - "Enterprise: talk to us".
  - The prices are the PRD's hypotheses, labelled as indicative.
- **FAQ:** an accordion of 5–6 real questions (Aadhaar not required, data export, how residents
  pay, multiple properties, trial, support).
- **Closing call to action:** a headline with an italic phrase and the Get started / Try the
  demo pills.
- **Footer:** warm background; columns Product, Company, Resources, Legal (links to sections
  or placeholders that exist); copyright.

## Acceptance criteria
- AC1: `/` renders every section above with the content listed, as a server component
  (client JS only for the header menu, tabs, accordions and reveal), with no CSP violation
  (fonts and images self-hosted; no inline styles needing `unsafe-inline`).
- AC2: Accessibility: one `h1`; headings in order; tabs and accordions follow the WAI-ARIA
  patterns (arrow keys, `aria-selected` / `aria-expanded`); visible focus; every image has
  meaningful alt text or is decorative (`alt=""`); text contrast meets the ratios above in light
  and dark, checked by `tests/ui/design-tokens.test.ts`-style unit checks on the landing
  palette.
- AC3: Layout holds from 320 px to 1440 px with no horizontal scroll; the header collapses to a
  menu below 768 px.
- AC4: Motion is disabled under `prefers-reduced-motion` (CSS media query and the reveal
  script both respect it); content is visible without JavaScript (reveal classes are added by
  script, not present in the server HTML).
- AC5: Performance: the hero image is the LCP with `priority`, others lazy; images are served
  through `next/image` with explicit sizes; fonts use `display: swap`.
- AC6: No reference-site brand, logo, copy or photo appears; image credits are recorded.

## Non-functional
- **Speed:** Lighthouse-level targets: LCP < 2.5 s on 4G, CLS < 0.1.
- **Text:** all copy is in the glossary's words (resident, bed, stay, dues).

## Decisions
- **Fonts:** Instrument Sans + Instrument Serif (Google Fonts, self-hosted by `next/font`)
  are loaded only in the landing page module, so the app's IBM Plex stays unchanged.
  *Superseded by `docs/specs/app-redesign.md` (2026-12-07): the landing now uses the root
  layout's Instrument Sans and Bricolage Grotesque, and the italic serif accent is gone.*
- **Landing-scoped styles:** a landing CSS module or Tailwind classes plus a landing-scoped
  set of CSS variables on the wrapper. The global tokens are not touched.
