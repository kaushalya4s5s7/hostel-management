import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { Wordmark, WordmarkMark } from "@/components/brand/wordmark";
import { TOTP_ISSUER } from "@/server/identity/totp-setup";

/** brand-jostel AC1 to AC4: the name, the mark, the display face and the brass token. */
const root = join(process.cwd(), "src");
const read = (path: string) => readFileSync(join(root, path), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx?|css|svg)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

describe("the name (AC1)", () => {
  it("the title is Jostel with a template", () => {
    const layout = read("app/layout.tsx");
    expect(layout).toContain('default: "Jostel"');
    expect(layout).toContain('template: "%s | Jostel"');
  });

  it("no user-facing source says Hostel Management", () => {
    const hits = sourceFiles(root).filter((file) =>
      readFileSync(file, "utf8").includes("Hostel Management"),
    );
    expect(hits).toEqual([]);
  });

  it("the TOTP issuer and mail product are Jostel", () => {
    expect(TOTP_ISSUER).toBe("Jostel");
    expect(read("server/mail/templates.ts")).toContain('const PRODUCT = "Jostel"');
  });
});

describe("the mark (AC2)", () => {
  it("renders the door, the J and the brass terminal after the J", () => {
    const html = renderToStaticMarkup(createElement(WordmarkMark));
    expect(html).toContain("M4 22V10a8 8 0 0 1 16 0v12z");
    expect(html).toContain("M14.5 7.5v7.2a3 3 0 0 1-6 0");
    expect(html).toContain('cx="8.5" cy="14.6" r="1.55"');
    expect(html.indexOf("M14.5 7.5")).toBeLessThan(html.indexOf('cx="8.5"'));
    expect(html).not.toContain('cx="8.4"');
  });

  it("the wordmark carries the name", () => {
    expect(renderToStaticMarkup(createElement(Wordmark, { href: null }))).toContain("Jostel");
  });

  it("icon.svg has the three fixed colours and the same shapes", () => {
    const svg = read("app/icon.svg");
    for (const needle of ["#1f6b5c", "#ffffff", "#c9a45c", "M4 22V10a8 8 0 0 1 16 0v12z"]) {
      expect(svg).toContain(needle);
    }
    expect(svg).toContain('cx="8.5" cy="14.6" r="1.55"');
  });
});

describe("the display face (AC3)", () => {
  it("is loaded once in the root layout and exposed as font-display", () => {
    expect(read("app/layout.tsx")).toContain("Instrument_Serif");
    expect(read("app/layout.tsx")).toContain("--font-display-src");
    expect(read("app/globals.css")).toMatch(/--font-display:\s*var\(--font-display-src\)/);
  });

  it("the signed-in app never uses it", () => {
    const allowed = [
      "components/landing/",
      "components/brand/",
      "app/page.tsx",
      "app/globals.css",
      "app/layout.tsx",
      // The auth pages' photograph panel is a public brand surface, not the signed-in app.
      "app/(auth)/layout.tsx",
    ];
    const hits = sourceFiles(root)
      .filter((file) => /font-display/.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(root.length + 1))
      .filter((file) => !allowed.some((prefix) => file.startsWith(prefix)));
    expect(hits).toEqual([]);
  });
});

describe("brass (AC4)", () => {
  it("is defined in both themes and the landing", () => {
    const css = read("app/globals.css");
    expect(css).toMatch(/:root\s*\{[^}]*--brass:\s*#9a7b3f/);
    expect(css).toMatch(/\.dark\s*\{[^}]*--brass:\s*#c9a45c/);
    const landing = read("components/landing/landing.css");
    expect(landing).toMatch(/\.landing\s*\{[^}]*--ld-brass:\s*#9a7b3f/);
    expect(landing).toMatch(/\.dark \.landing\s*\{[^}]*--ld-brass:\s*#c9a45c/);
  });

  it("is never a background fill", () => {
    // The carousel's 8 px active dot is the one specified exception.
    const hits = sourceFiles(root)
      .filter((file) => !file.endsWith("day-carousel.tsx"))
      .filter((file) => /bg-(\[var\(--ld-brass\)\]|brass)/.test(readFileSync(file, "utf8")));
    expect(hits).toEqual([]);
  });
});
