import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";

/**
 * scripts/db/check-drift.sh must pass only when drizzle-kit positively reports no change
 * (AC8, review of foundation-05): drizzle-kit exits 0 on errors and on prompts it can't show.
 * Each case runs the script against a mutated copy of the schema (inside the repo so it can
 * resolve drizzle-orm).
 */
const dir = "node_modules/.cache/drift-check-test";
const schema = readFileSync("src/server/db/schema.ts", "utf8");

function runWith(source: string, name: string) {
  mkdirSync(dir, { recursive: true });
  const file = `${dir}/${name}.ts`;
  writeFileSync(file, source);
  const result = spawnSync("scripts/db/check-drift.sh", {
    env: { ...process.env, DRIFT_SCHEMA: `./${file}` },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("migration drift check", () => {
  // AC8
  it("passes when the schema matches the committed migrations", () => {
    const { status, output } = runWith(schema, "same");
    expect(output).toMatch(/No drift/);
    expect(status).toBe(0);
  });

  // AC8
  it("fails on an added column with no migration", () => {
    const changed = schema.replace(
      'name: text("name").notNull(),',
      'name: text("name").notNull(),\n    extra: text("extra"),',
    );
    expect(changed).not.toBe(schema);
    expect(runWith(changed, "added").status).toBe(1);
  });

  // AC8: a rename needs an interactive prompt, which drizzle-kit can't show without a TTY.
  it("fails on a renamed column", () => {
    const changed = schema.replace('slug: text("slug")', 'slug: text("handle")');
    expect(changed).not.toBe(schema);
    expect(runWith(changed, "renamed").status).toBe(1);
  });

  // AC8: drizzle-kit reports a broken schema file and still exits 0.
  it("fails when the schema file does not compile", () => {
    expect(runWith(`${schema}\nexport const broken = ;\n`, "broken").status).toBe(1);
  });
});
