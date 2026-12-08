import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/jobs.yml", "utf8");
const liveTeardown = readFileSync("e2e/live/global-teardown.ts", "utf8");
const playwright = readFileSync("playwright.config.ts", "utf8");

const deploy = readFileSync("scripts/deploy-scheduler.sh", "utf8");

/**
 * The scheduler (review-round-1 AC2 and AC13, ADR-032) and the live suite's demo reset (AC3):
 * the files are read as text, as `ci-workflow.test.ts` does.
 */
describe("the AWS scheduler's deploy script", () => {
  // AC13
  it("schedules the job runner every 5 minutes and the demo reset at 03:00 IST", () => {
    expect(deploy).toContain('schedule hostel-jobs-run "rate(5 minutes)" /api/jobs/run 0');
    expect(deploy).toContain('schedule hostel-demo-reset "cron(30 21 * * ? *)" /api/demo/reset 2');
    expect(deploy).toContain("--schedule-expression-timezone UTC");
  });

  // AC13: least privilege, and no secret value in the script.
  it("lets the function read one secret and the scheduler invoke one function", () => {
    expect(deploy).toContain("secret:${SECRET_ID}-*");
    expect(deploy.match(/secretsmanager:[A-Za-z*]+/g)).toEqual(["secretsmanager:GetSecretValue"]);
    expect(deploy.match(/lambda:InvokeFunction/g)).toHaveLength(1);
    expect(deploy).toContain("aws:SourceAccount");
    expect(deploy).not.toMatch(/get-secret-value/);
    expect(deploy).not.toMatch(/[0-9]{12}/);
  });
});

describe("the jobs workflow, run by hand", () => {
  // AC2, AC13: GitHub never started the schedule, so the workflow has none.
  it("calls the job runner and the demo reset on request only", () => {
    expect(workflow).not.toMatch(/^\s*schedule:/m);
    expect(workflow).not.toContain("cron:");
    expect(workflow).toContain("workflow_dispatch:");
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

// review-round-1 AC16: the free operations are scripts; these read them as text.
describe("the operations scripts", () => {
  const port = readFileSync("scripts/restrict-db-port.sh", "utf8");
  const drill = readFileSync("scripts/restore-drill.sh", "utf8");

  // AC16
  it("narrows the database port to AWS's ranges and rolls back when the site is not ready", () => {
    expect(port).toContain('p["region"] == os.environ["REGION"] and p["service"] == "EC2"');
    expect(port).toContain('[ "${cidr}" = "0.0.0.0/0" ]');
    expect(port).toContain('[ "${count}" -lt 10 ] || [ "${count}" -gt 58 ]');
    expect(port).toMatch(/if ! ready; then[\s\S]*open_again\n\s+exit 1/);
    expect(port).toContain("Nothing changed.");
  });

  // AC16
  it("creates the two scheduler alarms on one topic and holds no address", () => {
    expect(deploy).toContain("--alarm-name hostel-jobs-trigger-errors");
    expect(deploy).toContain("--alarm-name hostel-jobs-trigger-silent");
    expect(deploy).toContain("--treat-missing-data breaching");
    expect(deploy).toContain('create-topic --region "${REGION}" --name hostel-alerts');
    expect(deploy).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/);
  });

  // AC16
  it("the restore drill always deletes its copy and its address rule, and prints no secret", () => {
    expect(drill).toContain("trap cleanup EXIT");
    expect(drill).toContain("--skip-final-snapshot --delete-automated-backups");
    expect(drill).toContain("revoke-security-group-ingress");
    // The database URL goes from Secrets Manager straight into the check, never into a variable.
    expect(drill).toMatch(/--output text \|\n\s+node scripts\/db\/restore-drill-check\.ts/);
    expect(drill).toContain("--use-latest-restorable-time");
  });
});
