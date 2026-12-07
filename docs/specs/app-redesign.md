---
type: spec
feature: app-redesign
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/app-redesign/
adrs: [ADR-013, ADR-019]
requirements: [N1, N13]
---

# Spec: App redesign (auth, shells, dashboard) [added]

## Problem and why now
The landing page was redesigned (premium, minimal, teal and mint), but sign-in and the app
behind it still look like the foundation placeholder: IBM Plex, plain borders, a bare sidebar
and a text-only Overview. The jump from the landing to the product feels like two products. The
human asked for the auth pages and the dashboards to be redesigned to match the landing, clean
and premium, with a distinctive, non-italic typeface, quiet banners and a good sidebar. The
landing switches to the same type so the product has one type system.

## Scope
- **In:**
  - one type system for the whole product: Bricolage Grotesque (headings, big numbers) and
    Instrument Sans (UI and body), in the root layout; IBM Plex and Instrument Serif removed;
  - global tokens in `globals.css` re-tuned to the landing palette (light and dark), with a
    radius hierarchy;
  - the shared UI primitives in `src/components/ui/**` restyled (button, input, label, card,
    badge, dialog, toast, skeleton);
  - the auth layout and every page under `src/app/(auth)/**`, plus `/orgs`;
  - the management shell (sidebar, top bar, banners), the resident portal shell, the platform
    console shell;
  - shared page building blocks: `PageHeader`, `WelcomeBanner` (with the bed-grid motif),
    `StatTile`, `EmptyState`, a table style;
  - the Overview dashboard, and the existing list pages moved onto the building blocks
    (properties list, residents list, staff, activity, plan, support, platform pages);
  - the landing: shared fonts, italic-serif accents and all-caps labels removed (layout, photos,
    sections and copy otherwise unchanged).
- **Out (explicitly):**
  - new routes, new data or new queries (the Overview shows only what `listProperties` and
    existing calls already return);
  - any server module, schema, permission or action change;
  - files that the in-flight wave-4 tracks are changing: `src/components/allocation/**`,
    `src/app/o/[orgSlug]/residents/[residentId]/**`, `src/components/maintenance/**`,
    `src/app/o/[orgSlug]/maintenance/**`, `src/components/shell/nav-items.ts` (they append
    sections; the redesign must not edit it). Their pages inherit the new look through the
    tokens and primitives;
  - a new dependency (fonts come from `next/font/google`, already used).

## Design system
- **Typography:**
  - `--font-sans` = Instrument Sans (variable), `--font-heading` = Bricolage Grotesque
    (variable, optical size on). Both self-hosted by `next/font`, `display: swap`.
  - Headings: Bricolage 600, tracking −0.02em (−0.03em at ≥ 32 px), line height 1.1.
  - Scale (px): 12, 13, 14 (UI default), 16 (body), 20, 24, 30 (page title, 36 at ≥ 768 px),
    44–56 (welcome headline).
  - No italics, no all-caps labels, no tracked-out eyebrows. Section labels are sentence case
    at 13 px in the muted colour, only where they name a group.
  - `tabular-nums` stays on for numbers.
- **Colour (light / dark), as tokens in `globals.css`:**

  | Token | Light | Dark | Use |
  |---|---|---|---|
  | `--background` | `#f6f8f6` | `#0d1210` | the canvas |
  | `--card` / `--popover` | `#ffffff` | `#141a17` | panels |
  | `--foreground` | `#111613` | `#eef2ef` | text |
  | `--muted` | `#eef2ef` | `#1a221e` | quiet fills |
  | `--muted-foreground` | `#4d5852` | `#a5b0aa` | secondary text |
  | `--primary` | `#1f6b5c` | `#5fc4ae` | primary actions, key numbers |
  | `--primary-hover` | `#17554a` | `#7fd3c0` | |
  | `--primary-foreground` | `#ffffff` | `#07201a` | |
  | `--accent` | `#d9f0ea` | `#173a33` | active nav, highlights, banners |
  | `--accent-foreground` | `#0e2a24` | `#e6f4f0` | |
  | `--secondary` | `#e8eeea` | `#202a25` | secondary buttons |
  | `--border` | `#e1e7e3` | `#26302b` | hairlines |
  | `--input` | `#7d8a83` | `#75808f` | input borders (≥ 3:1) |
  | `--ring` | `#1f6b5c` | `#5fc4ae` | focus |
  | `--sidebar` | `#fbfcfb` | `#101613` | sidebar surface |

  Bed and status colours stay as they are. Every text pair meets 4.5:1, checked by
  `tests/ui/design-tokens.test.ts` (pairs added for the new tokens; none loosened).
- **Shape:**
  - pills (`rounded-full`) for buttons, chips and badges;
  - 12 px for inputs and small controls;
  - 20 px for panels and stat tiles;
  - 28 px for banners and the auth photo panel (the landing's image radius).
  - Hairline borders; no drop shadow on panels; one soft shadow only on popovers, menus,
    dialogs and toasts.
- **Signature, the bed-grid motif:**
  - a field of small rounded squares, drawn like the occupancy board, a few tinted;
  - pure CSS/SVG, decorative (`aria-hidden`), no image request;
  - used in only two places: the auth photo panel and the dashboard welcome banner.
- **Motion:**
  - one moment only: the welcome banner's grid cells fade in once on load, staggered;
  - otherwise only state changes (menu open, hover on interactive items, 150 ms);
  - everything off under `prefers-reduced-motion`.

## Screens
- **Auth (`(auth)` layout):**
  - Two columns at ≥ 1024 px. On the left, the wordmark (linking to `/`), the form in a column
    ≤ 400 px, and a footer line with the theme switch. On the right, a 28 px rounded panel with
    a landing photo (`public/landing/`, via `next/image`), a teal veil, the bed-grid motif and
    one line of product copy.
  - Below 1024 px: one column, no panel.
  - Pages keep their headings and copy. Page heading in Bricolage; a one-line subtitle
    (sign-in: "Welcome back. Sign in to your organisation.").
  - Inputs 44 px tall; primary button full width.
  - Demo sign-in becomes a set of role tiles (icon, role, one-line description).
  - The account security and MFA setup pages use the same layout, without the photo panel.
- **Management shell:**
  - **Sidebar (≥ 768 px, 17 rem, sticky):**
    - the wordmark (a small bed-grid mark plus the name);
    - an organisation block: name, plus the role line or switcher;
    - the nav: icon and label, 40 px rows, a mint pill for the current page, hover in muted;
    - at the bottom, the theme switch and the user menu.
  - **Top bar:** slim (56 px), holding the mobile menu button. The user menu moves to the
    sidebar on desktop and stays in the top bar on mobile.
  - **Banners** (demo, subscription, support access): slim rounded strips inside the content
    column, an icon, one sentence and a link. Same roles and copy as today.
  - Below 768 px the sidebar keeps today's disclosure behaviour (focus, Escape, close on
    navigate).
- **Overview dashboard:**
  - **`WelcomeBanner`:** "Good morning, <first name>" (by the organisation's time zone), the
    organisation name, the bed-grid motif. Primary action: "Add a property" when there are
    none, else "Open properties".
  - **Stat tiles** from the existing data: properties, physical beds, sellable beds.
  - **Lists:** the properties list (each row links to its board) and a next-steps checklist
    showing only the steps that still apply.
- **List pages:**
  - `PageHeader`: title, subtitle, actions on the right.
  - Totals as `StatTile`s.
  - Tables: hairline rows, 13 px muted headers in sentence case, hover row tint, numbers right
    aligned, inside a 20 px rounded panel.
  - `EmptyState`: icon, heading, one sentence, action.
- **Portal shell:** header with the hostel name and a small mark; the bottom nav's current tab
  as a mint pill around the icon.
- **Platform shell:** the same top-bar language as the management shell.
- **`/orgs`:** organisation choices as 20 px panels with an initial avatar, the name and roles.
- **Landing:**
  - root fonts replace the landing's own;
  - the `ld-serif` spans become plain text (the headline reads in one weight);
  - the all-caps labels become sentence-case muted labels or are removed where they repeat the
    heading;
  - everything else unchanged.

## Acceptance criteria
- AC1: One type system. Instrument Sans for text and Bricolage Grotesque for headings are
  loaded once in the root layout through `next/font`; no IBM Plex, Instrument Serif or italic
  style remains in `src/` (a test greps for them); headings use `font-heading`.
- AC2: Tokens. `globals.css` carries the palette above in light and dark;
  `tests/ui/design-tokens.test.ts` passes, with pairs added for `--sidebar` and
  `--accent-foreground`/`--accent` in both themes; the landing palette test still passes.
- AC3: Auth. Every `(auth)` page and `/orgs` render in the new layout with unchanged form
  behaviour (the existing unit/e2e assertions for these flows stay untouched); the photo panel
  appears only at ≥ 1024 px, uses `next/image` with `alt=""` (decorative) or meaningful alt, and
  adds no CSP violation.
- AC4: Shells. Management, portal and platform shells match the screens above; the sidebar
  keeps its disclosure behaviour below 768 px; `aria-current` marks the current page; the skip
  link and `main#main-content` stay.
- AC5: Overview. The welcome banner, the three stat tiles and the lists render from existing
  data only, with no new query or server change; with zero properties the banner action is "Add
  a property" (only for roles with `property.manage`).
- AC6: Building blocks. `PageHeader`, `StatTile`, `EmptyState` and the table style live in
  `src/components/layout/` and are used by the listed pages; no page outside scope (wave-4
  files) is edited.
- AC7: Quality floor. Text contrast as AC2; visible focus on everything; layout holds 320 →
  1440 px with no sideways scroll; motion off under `prefers-reduced-motion`; no inline `style`
  attributes (CSP).

## Non-functional
- No new dependency. Two font families (variable) in total, down from three (Plex Sans, Plex
  Condensed, Instrument Sans/Serif on the landing).
- Copy follows the glossary (resident, bed, stay, dues) and stays plain and in sentence case.

## Decisions
- **Fonts:** Bricolage Grotesque and Instrument Sans, chosen by the human on 2026-12-07 ("not
  too italic, a premium sleek font"). ADR-013's UI system stands; only the type and tokens
  change.
- **Unify the landing:** chosen by the human; the landing's italic-serif accent goes.
- **Merge target:** `integration` only (the human promotes to `main`).
- **Debt ids:** TD80–TD84 / KD80–KD84.
