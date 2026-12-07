import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Retro R73: Drizzle's node-postgres driver returns timestamp columns of a raw `tx.execute`
 * as strings, whatever the row's generic says. A snake_case row field typed `Date` compiled,
 * then `.getTime()` threw on the live approvals page (500). Raw rows type timestamps as
 * `string` and convert with `new Date(...)` where a `Date` is needed.
 */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("raw query rows (R73)", () => {
  it("never type a snake_case row field as Date", () => {
    const offenders = sourceFiles("src").flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, i) =>
          /\b[a-z0-9]+_[a-z0-9_]+\??:\s*Date\b/.test(line) ? [`${file}:${i + 1}`] : [],
        ),
    );
    expect(offenders).toEqual([]);
  });
});
