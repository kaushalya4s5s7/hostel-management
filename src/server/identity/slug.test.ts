import { describe, expect, it } from "vitest";
import { nextFreeSlug, slugFromName } from "./slug";

describe("slugFromName (ADR-021)", () => {
  // AC1
  it("lower-cases ASCII and joins words with hyphens", () => {
    expect(slugFromName("Sunrise PG")).toBe("sunrise-pg");
    expect(slugFromName("  Shree  Sai -- Boys' Hostel (Pune) ")).toBe("shree-sai-boys-hostel-pune");
  });

  // AC1: accents are folded to ASCII; a name with no ASCII letters still gets a valid slug.
  it("folds accents and falls back when nothing ASCII is left", () => {
    expect(slugFromName("Café Résidence")).toBe("cafe-residence");
    expect(slugFromName("सूर्योदय पीजी")).toBe("org");
    expect(slugFromName("!!!")).toBe("org");
  });

  // AC1: matches the organizations_slug_format check and stays short enough for a URL.
  it("always matches the slug format and is at most 48 characters", () => {
    for (const name of ["A", "x".repeat(200), "Sunrise PG 2", "a - b - c", "9 to 5 Stay"]) {
      const slug = slugFromName(name);
      expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(slug.length).toBeLessThanOrEqual(48);
    }
    expect(slugFromName(`${"word ".repeat(9)}tail`)).not.toMatch(/-$/);
  });
});

describe("nextFreeSlug", () => {
  // AC1: `sunrise-pg`, then `sunrise-pg-2`, `-3`…
  it("returns the base, then the next numeric suffix after the highest taken", () => {
    expect(nextFreeSlug("sunrise-pg", [])).toBe("sunrise-pg");
    expect(nextFreeSlug("sunrise-pg", ["sunrise-pg"])).toBe("sunrise-pg-2");
    expect(nextFreeSlug("sunrise-pg", ["sunrise-pg", "sunrise-pg-2", "sunrise-pg-7"])).toBe(
      "sunrise-pg-8",
    );
  });

  // AC1: other organisations that merely share a prefix do not count.
  it("ignores slugs that only share a prefix", () => {
    expect(nextFreeSlug("sunrise", ["sunrise", "sunrise-pg", "sunrise-pg-9"])).toBe("sunrise-2");
    expect(nextFreeSlug("sunrise-pg", ["sunrise-pg-annex"])).toBe("sunrise-pg");
  });
});
