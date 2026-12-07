import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLOCK_FILES } from "../../vitest.config";

// Retro R50: a file that moves Date forward while calling Better Auth prunes the shared
// rate_limit table for every file running beside it, so it must run alone (CLOCK_FILES).
describe("vitest configuration", () => {
  it("runs every test file that fakes the clock in its own group", () => {
    const faking = ["src", "tests"]
      .flatMap((root) =>
        readdirSync(root, { recursive: true, encoding: "utf8" }).map((f) => `${root}/${f}`),
      )
      .filter(
        (file) => /\.test\.tsx?$/.test(file) && file !== "tests/harness/vitest-config.test.ts",
      )
      .filter((file) => /setSystemTime\(/.test(readFileSync(file, "utf8")))
      .sort();
    expect(faking).toEqual([...CLOCK_FILES].sort());
  });
});
