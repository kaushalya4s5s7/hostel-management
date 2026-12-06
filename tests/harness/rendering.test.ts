import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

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
      .filter((file) =>
        /runtime\s*[:=]\s*["'`]edge["'`]/.test(readFileSync(`src/${file}`, "utf8")),
      );
    expect(offenders).toEqual([]);
  });

  // AC14: the scan itself recognises the declarations it is looking for.
  it("the Edge check recognises both declaration forms", () => {
    const pattern = /runtime\s*[:=]\s*["'`]edge["'`]/;
    expect(pattern.test('export const runtime = "edge";')).toBe(true);
    expect(pattern.test("export const config = { runtime: 'edge' };")).toBe(true);
    expect(pattern.test('export const runtime = "nodejs";')).toBe(false);
  });
});
