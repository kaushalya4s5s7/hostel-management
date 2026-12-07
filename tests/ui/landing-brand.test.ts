import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { floorCounts } from "@/components/landing/motifs";

/** brand-jostel AC5 to AC9, the parts a unit test can see (the rest is in e2e/brand.spec.ts). */
const root = join(process.cwd(), "src");
const read = (path: string) => readFileSync(join(root, path), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx?|css)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

describe("landing", () => {
  it("the hero card's figures come from its board data (AC5)", () => {
    const { occupied, total } = floorCounts();
    expect([occupied, total]).toEqual([12, 16]);
    expect(read("components/landing/hero.tsx")).toContain("Know which bed is free");
    const hero = read("components/landing/hero.tsx");
    expect(hero).toMatch(/<h1[^>]*font-heading/s);
    // One serif line, italic, as its own line.
    expect(hero.match(/font-display/g)).toHaveLength(1);
    expect(hero).toMatch(
      /<span className="[^"]*font-display[^"]*italic[^"]*">\s*finally in one place\./,
    );
  });

  it("the photo band holds three captioned photographs (AC5)", () => {
    const band = read("components/landing/photo-band.tsx");
    expect(band.match(/caption:/g)).toHaveLength(3);
    expect(band).toContain("h-80");
  });

  it("the carousel has named buttons, no autoplay, scroll-snap (AC6)", () => {
    const carousel = read("components/landing/day-carousel.tsx");
    expect(carousel).toContain('aria-label="Previous slide"');
    expect(carousel).toContain('aria-label="Next slide"');
    expect(carousel).not.toMatch(/setInterval|autoplay/i);
    expect(read("components/landing/landing.css")).toContain("scroll-snap-type");
    expect(read("components/landing/landing.css")).toMatch(
      /prefers-reduced-motion[\s\S]*scroll-behavior:\s*auto/,
    );
  });

  it("the footer is dark green with a decorative cropped Jostel (AC7)", () => {
    expect(read("components/landing/landing.css")).toMatch(/--ld-footer:\s*#123d35/);
    const footer = read("components/landing/site-footer.tsx");
    // The word is a CSS pseudo-element: decorative text a scanner cannot flag.
    expect(footer).toMatch(
      /aria-hidden="true"[\s\S]*font-heading[\s\S]*before:content-\['Jostel'\]/,
    );
    expect(footer).toContain("--ld-brass");
  });

  it("glass is used in exactly the header, the hero card and the auth panel (A194)", () => {
    const hits = sourceFiles(root)
      .filter((file) => /ld-glass|backdrop-blur|backdrop-filter/.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(root.length + 1))
      .sort();
    expect(hits).toEqual([
      "app/(auth)/layout.tsx",
      "components/landing/hero.tsx",
      "components/landing/landing.css",
      "components/landing/site-header.tsx",
    ]);
  });
});

describe("headers (AC8)", () => {
  it("the staff frame and the portal layout render the Sign out button", () => {
    expect(read("components/shell/management-frame.tsx")).toContain("<HeaderSignOut");
    expect(read("app/portal/layout.tsx")).toContain("<HeaderSignOut");
    expect(read("app/portal/profile/page.tsx")).not.toContain("SignOutButton");
  });
});
