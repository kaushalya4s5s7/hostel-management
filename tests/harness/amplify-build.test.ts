import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const spec = readFileSync("amplify.yml", "utf8");
const commands = spec
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line.startsWith("- "))
  .map((line) => line.slice(2));

describe("amplify.yml (ADR-015, foundation-11)", () => {
  // Retro R18: Amplify's SSR packaging does not follow pnpm's symlinked node_modules, so a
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

  // AC18: the demo is off unless the Amplify variable says true; then it is seeded, as the app,
  // after the migrations and with the runtime configuration already written.
  it("passes DEMO_MODE through (default false) and seeds the demo only when it is true", () => {
    expect(commands).toContain(
      `printf 'DEMO_MODE=%s\\n' "\${DEMO_MODE:-false}" >> .env.production`,
    );
    const seed = commands.findIndex((command) => command.includes("scripts/seed-demo.ts"));
    expect(seed).toBeGreaterThanOrEqual(0);
    expect(commands[seed]).toMatch(/^if \[ "\$\{DEMO_MODE:-false\}" = "true" \]; then node /);
    expect(commands[seed]).toContain("--env-file=.env.production");
    const migrate = commands.findIndex((command) =>
      command.includes("drizzle-kit/bin.cjs migrate"),
    );
    const demoEnv = commands.findIndex((command) => command.startsWith("printf 'DEMO_MODE"));
    expect(seed).toBeGreaterThan(migrate);
    expect(seed).toBeGreaterThan(demoEnv);
  });

  // Secrets come from Secrets Manager inside the build, never from the console or the repo.
  it("reads the database URLs from Secrets Manager", () => {
    expect(spec).toContain("--secret-id hostel/prod/migration-url");
    expect(spec).toContain("--secret-id hostel/prod/database-url");
    expect(spec).not.toMatch(/postgres(ql)?:\/\//);
  });

  // review-round-1 AC12 (ADR-031): the provider is an Amplify variable (default simulated); with
  // razorpay the two test keys are read from Parameter Store inside the build, before the seed.
  it("passes PAYMENT_PROVIDER through and reads the Razorpay keys only when it is razorpay", () => {
    expect(commands).toContain(
      `printf 'PAYMENT_PROVIDER=%s\\n' "\${PAYMENT_PROVIDER:-simulated}" >> .env.production`,
    );
    const keys = commands.findIndex((command) => command.includes("razorpay-key-secret"));
    expect(keys).toBeGreaterThanOrEqual(0);
    expect(commands[keys]).toMatch(
      /^if \[ "\$\{PAYMENT_PROVIDER:-simulated\}" = "razorpay" \]; then /,
    );
    expect(commands[keys]).toContain("--name /hostel/prod/razorpay-key-id");
    expect(commands[keys]).toContain("--name /hostel/prod/razorpay-key-secret");
    expect(commands[keys]).toContain("--with-decryption");
    expect(spec).not.toMatch(/rzp_(test|live)_/);
    const seed = commands.findIndex((command) => command.includes("scripts/seed-demo.ts"));
    expect(keys).toBeLessThan(seed);
  });
});
