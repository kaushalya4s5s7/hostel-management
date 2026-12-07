import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

/** One pattern for the scan and its self-test, so weakening it fails the self-test. */
const EDGE_RUNTIME = /runtime\s*[:=]\s*["'`](experimental-)?edge["'`]/;

describe("rendering configuration (ADR-019)", () => {
  // AC14
  it("has Cache Components and partial prefetching disabled", () => {
    expect(nextConfig.cacheComponents).toBe(false);
    expect(nextConfig.partialPrefetching).toBe(false);
  });

  // AC14: Amplify Hosting does not support the Edge runtime.
  it("no file under src/ declares the Edge runtime", () => {
    const offenders = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(ts|tsx|js|jsx|mjs)$/.test(file))
      .filter((file) => EDGE_RUNTIME.test(readFileSync(`src/${file}`, "utf8")));
    expect(offenders).toEqual([]);
  });

  // ADR-022: an experimental Next.js flag is adopted only through an ADR, so this list is the
  // record; adding a flag here without one is the mistake this test exists to catch.
  it("enables only the experimental flags an ADR records", () => {
    expect(Object.keys(nextConfig.experimental ?? {}).sort()).toEqual(["authInterrupts"]);
  });

  // ADR-022: forbidden() sets 403 only before streaming starts; a loading.tsx above the check
  // would turn the status into 200 while the 403 page still renders.
  it("has no loading.tsx in the management shell, where pages call forbidden()", () => {
    const loading = readdirSync("src/app/o", { recursive: true, encoding: "utf8" }).filter((f) =>
      /(^|\/)loading\.(tsx|ts|jsx|js)$/.test(f),
    );
    expect(loading).toEqual([]);
  });

  // AC14: the scan itself recognises the declarations it is looking for.
  it("the Edge check recognises every declaration form", () => {
    expect(EDGE_RUNTIME.test('export const runtime = "edge";')).toBe(true);
    expect(EDGE_RUNTIME.test("export const config = { runtime: 'edge' };")).toBe(true);
    expect(EDGE_RUNTIME.test('export const runtime = "experimental-edge";')).toBe(true);
    expect(EDGE_RUNTIME.test('export const runtime = "nodejs";')).toBe(false);
  });
});
