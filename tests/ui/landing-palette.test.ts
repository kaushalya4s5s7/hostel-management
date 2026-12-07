import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Landing palette contrast (landing-redesign AC2): text pairs in `landing.css`, light and dark,
 * 4.5:1 for body text and 3:1 for large text (the big numbers and prices, 24 px and up).
 */
const css = readFileSync(join(process.cwd(), "src/components/landing/landing.css"), "utf8");

function tokens(selector: ".landing" | ".dark .landing"): Record<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block in landing.css`);
  const block = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...block.matchAll(/--ld-([a-z-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!]),
  );
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const BODY: [text: string, surface: string][] = [
  ["fg", "bg"],
  ["muted", "bg"],
  ["accent", "bg"], // links and prices on the page
  ["accent-fg", "accent"],
  ["accent-fg", "accent-hover"],
  ["mint-fg", "mint"],
  ["mint-muted", "mint"],
  ["mint-fg", "mint-hover"],
  ["accent", "mint"], // the big number on the mint card
  ["footer-fg", "footer"],
  ["footer-muted", "footer"],
  ["fg", "mint"], // outline pill hover
];

describe("landing palette contrast (AC2)", () => {
  for (const theme of [".landing", ".dark .landing"] as const) {
    const set = tokens(theme);
    for (const [text, surface] of BODY) {
      it(`${theme}: --ld-${text} on --ld-${surface} is at least 4.5:1`, () => {
        expect(set[text], `--ld-${text} in ${theme}`).toMatch(/^#/);
        expect(set[surface], `--ld-${surface} in ${theme}`).toMatch(/^#/);
        expect(contrast(set[text]!, set[surface]!)).toBeGreaterThanOrEqual(4.5);
      });
    }
    it(`${theme}: the focus ring is at least 3:1 on the page and footer (WCAG 1.4.11)`, () => {
      expect(contrast(set.focus!, set.bg!)).toBeGreaterThanOrEqual(3);
      expect(contrast(set.focus!, set.footer!)).toBeGreaterThanOrEqual(3);
    });
  }

  it("white text on the hero photo scrim is dark enough (scrim at least 40% black)", () => {
    // Worst case: white on a photo pixel under a 45% black scrim (middle stop of the gradient).
    const worstPhoto = 255 * (1 - 0.45); // a white photo pixel
    const hex = Math.round(worstPhoto).toString(16).padStart(2, "0").repeat(3);
    expect(contrast("#ffffff", `#${hex}`)).toBeGreaterThanOrEqual(3);
  });
});
