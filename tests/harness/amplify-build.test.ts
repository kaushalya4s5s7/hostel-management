import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const spec = readFileSync("amplify.yml", "utf8");
const commands = spec
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line.startsWith("- "))
  .map((line) => line.slice(2));

describe("amplify.yml (ADR-015, foundation-11)", () => {
  // Retro R16: Amplify's SSR packaging does not follow pnpm's symlinked node_modules, so a
  // server-only dependency (pg) was missing at runtime and /api/ready crashed with an empty 500.
  it("installs with a hoisted node_modules layout and the frozen lockfile", () => {
    const install = commands.filter((command) => command.startsWith("pnpm install"));
    expect(install).toEqual(["pnpm install --frozen-lockfile --config.node-linker=hoisted"]);
  });

  // Migrations run before the build, so a failed migration stops the deploy (doc 10 §10.8.2).
  it("runs migrations before building", () => {
    const migrate = commands.findIndex((command) =>
      command.includes("drizzle-kit/bin.cjs migrate"),
    );
    const build = commands.indexOf("pnpm build");
    expect(migrate).toBeGreaterThanOrEqual(0);
    expect(build).toBeGreaterThan(migrate);
  });

  // Secrets come from Secrets Manager inside the build, never from the console or the repo.
  it("reads the database URLs from Secrets Manager", () => {
    expect(spec).toContain("--secret-id hostel/prod/migration-url");
    expect(spec).toContain("--secret-id hostel/prod/database-url");
    expect(spec).not.toMatch(/postgres(ql)?:\/\//);
  });
});
