import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * app-redesign AC1: one type system. Instrument Sans (text) and Bricolage Grotesque (headings)
 * are loaded once in the root layout; no other family and no italics remain in `src/`.
 */
const root = join(process.cwd(), "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx?|css)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

const files = sourceFiles(root);

describe("one type system (AC1)", () => {
  for (const needle of ["IBM_Plex", "Plex", "font-style: italic", "ld-serif", "font-landing"]) {
    it(`src/ has no "${needle}"`, () => {
      const hits = files.filter((file) => readFileSync(file, "utf8").includes(needle));
      expect(hits).toEqual([]);
    });
  }

  // brand-jostel AC3: the landing hero's second line may be italic (display face, whole line).
  it("has no italic utility class outside the landing hero", () => {
    const hits = files
      .filter((file) => /(^|[\s"'`:])italic(?=[\s"'`])/.test(readFileSync(file, "utf8")))
      .filter(
        (file) =>
          !file.endsWith(join("components", "landing", "hero.tsx")) &&
          !file.endsWith(join("app", "layout.tsx")), // the font loader names the style
      );
    expect(hits).toEqual([]);
  });

  it("loads both families once, in the root layout", () => {
    const layout = readFileSync(join(root, "app/layout.tsx"), "utf8");
    expect(layout).toContain("Instrument_Sans");
    expect(layout).toContain("Bricolage_Grotesque");
    expect(layout).toContain("Instrument_Serif");
    const loaders = files.filter((file) => readFileSync(file, "utf8").includes("next/font/google"));
    expect(loaders).toEqual([join(root, "app/layout.tsx")]);
  });

  it("points the font tokens at them and styles headings with the heading font", () => {
    const css = readFileSync(join(root, "app/globals.css"), "utf8");
    expect(css).toMatch(/--font-sans:\s*var\(--font-sans-src\)/);
    expect(css).toMatch(/--font-heading:\s*var\(--font-heading-src\)/);
    expect(css).toMatch(
      /h1,\s*h2,\s*h3,\s*\.font-heading\s*\{[^}]*font-family:\s*var\(--font-heading\)/,
    );
  });
});
