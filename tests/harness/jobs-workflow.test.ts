import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/jobs.yml", "utf8");
const liveTeardown = readFileSync("e2e/live/global-teardown.ts", "utf8");
const playwright = readFileSync("playwright.config.ts", "utf8");

/**
 * The scheduler without AWS (review-round-1 AC2, ADR-030) and the live suite's demo reset
 * (AC3): the files are read as text, as `ci-workflow.test.ts` does.
 */
describe("the scheduled jobs workflow", () => {
  // AC2
  it("calls the job runner every 5 minutes and the demo reset once a night", () => {
    expect(workflow).toContain('- cron: "*/5 * * * *"');
    expect(workflow).toMatch(/- cron: "\d+ \d+ \* \* \*"/);
    expect(workflow).toContain('"${BASE_URL}/api/jobs/run"');
    expect(workflow).toContain('"${BASE_URL}/api/demo/reset${FORCE}"');
    expect(workflow.match(/-X POST/g)).toHaveLength(2);
  });

  // AC2
  it("reads the secret only from the repository secret and never prints it", () => {
    const uses = workflow.match(/\$\{\{\s*secrets\.[A-Z_]+\s*\}\}/g) ?? [];
    expect(uses).toHaveLength(2);
    expect(new Set(uses.map((use) => use.replace(/\s/g, "")))).toEqual(
      new Set(["${{secrets.JOB_RUNNER_SECRET}}"]),
    );
    // The secret reaches the shell as an environment variable, not inside the script text.
    expect(workflow).not.toMatch(/run:[^\n]*secrets\./);
    expect(workflow).not.toMatch(/echo[^\n]*JOB_RUNNER_SECRET\}/);
    expect(workflow).not.toContain("set -x");
    expect(workflow).not.toMatch(/curl[^\n]*(-v|--verbose|--trace)/);
  });

  // AC2
  it("fails the run on a missing secret or an answer other than 200", () => {
    expect(workflow.match(/The repository secret JOB_RUNNER_SECRET is not set/g)).toHaveLength(2);
    expect(workflow.match(/if \[ "\$\{status\}" != "200" \]; then/g)).toHaveLength(2);
    expect(workflow).toContain("set -euo pipefail");
  });

  // AC2: least privilege, and one run of a kind at a time.
  it("holds no repository permission and does not overlap itself", () => {
    expect(workflow).toContain("permissions: {}");
    expect(workflow).toContain("cancel-in-progress: false");
    expect(workflow).not.toContain("actions/checkout");
  });
});

describe("the live suite's demo reset", () => {
  // AC3
  it("is the live configuration's global teardown", () => {
    expect(playwright).toContain('globalTeardown: "./e2e/live/global-teardown.ts"');
  });

  // AC3
  it("forces a reset with the secret from the environment, or says the demo was not reset", () => {
    expect(liveTeardown).toContain("/api/demo/reset?force=1");
    expect(liveTeardown).toContain("process.env.JOB_RUNNER_SECRET");
    expect(liveTeardown).toContain("Demo NOT reset");
    expect(liveTeardown).toContain("response.status !== 200");
  });
});
