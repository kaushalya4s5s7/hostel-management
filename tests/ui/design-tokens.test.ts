import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Text contrast of the colour tokens in `src/app/globals.css` (WCAG 2.2 1.4.3, 4.5:1), in both
 * themes. AC21 / TD20: the primary button's hover shade (`--primary-hover`) must stay readable
 * with its text, as its rest shade does; `hover:bg-primary/80` was 4.06:1 in light.
 */
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

function tokens(selector: ":root" | ".dark"): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block in globals.css`);
  const block = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!]),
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

const PAIRS: [text: string, surface: string][] = [
  ["primary-foreground", "primary"],
  ["primary-foreground", "primary-hover"],
  ["foreground", "background"],
  ["muted-foreground", "muted"],
  ["accent-foreground", "accent"],
  // app-redesign AC2: the sidebar, its mint current-page pill and popovers.
  ["foreground", "sidebar"],
  ["muted-foreground", "sidebar"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["muted-foreground", "background"],
  ["primary", "card"], // key numbers and links on panels
  ["secondary-foreground", "secondary"],
];

describe("design token contrast (AC21, TD20)", () => {
  for (const theme of [":root", ".dark"] as const) {
    const set = tokens(theme);
    for (const [text, surface] of PAIRS) {
      it(`${theme}: --${text} on --${surface} is at least 4.5:1`, () => {
        expect(set[text], `--${text} in ${theme}`).toMatch(/^#/);
        expect(set[surface], `--${surface} in ${theme}`).toMatch(/^#/);
        expect(contrast(set[text]!, set[surface]!)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
