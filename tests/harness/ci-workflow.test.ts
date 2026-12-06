import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
const lines = workflow.split("\n");

/** The `run:` commands, in order. */
const runs = lines
  .map((line) => /^\s*-?\s*run:\s*(.+)$/.exec(line)?.[1]?.trim())
  .filter((command): command is string => Boolean(command));

describe("CI workflow (AC17)", () => {
  // AC17
  it("runs on every push and every pull request", () => {
    expect(workflow).toMatch(/^on:\n {2}push:\n {2}pull_request:\n/m);
  });

  // AC17
  it("uses a Postgres 16 service and Node 24", () => {
    expect(workflow).toMatch(/image: postgres:16(-alpine)?\n/);
    expect(workflow).toMatch(/node-version: 24\n/);
  });

  // AC17: the gate first, then the browser suite; nothing swallows a failure.
  it("runs scripts/verify.sh, then the Playwright suite", () => {
    const verify = runs.indexOf("scripts/verify.sh");
    const e2e = runs.indexOf("pnpm test:e2e");
    expect(verify).toBeGreaterThanOrEqual(0);
    expect(e2e).toBeGreaterThan(verify);
    for (const command of runs) {
      expect(command).not.toMatch(/\|\|\s*true|\|\s*tail|; *exit 0/);
    }
    expect(workflow).not.toMatch(/continue-on-error:\s*true/);
  });

  // AC17: a tag can be moved by whoever controls the action's repository; a SHA can't.
  it("pins every third-party action to a full commit SHA", () => {
    const uses = lines
      .map((line) => /uses:\s*(\S+)/.exec(line)?.[1])
      .filter((ref): ref is string => Boolean(ref));
    expect(uses.length).toBeGreaterThan(0);
    for (const ref of uses) expect(ref).toMatch(/@[0-9a-f]{40}$/);
  });

  // AC17: the token can read the code and nothing else.
  it("grants the workflow token read-only contents permission", () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n/m);
  });
});
