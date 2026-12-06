import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// The PreToolUse hook that stops an agent weakening tests (METHODOLOGY §3). If this hook
// silently stops matching, the harness loses its main safeguard, so it is tested like code.
//
// The markers below are assembled at runtime (`m(...)`) because the hook rightly refuses any
// edit that writes a literal skip marker into a test file, including this one.
const m = (...parts: string[]) => parts.join(".");

function runGuard(payload: unknown): number {
  const result = spawnSync("python3", [".claude/hooks/guard_tests.py"], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  return result.status ?? -1;
}

const edit = (file_path: string, old_string: string, new_string: string) => ({
  tool_name: "Edit",
  tool_input: { file_path, old_string, new_string },
});
const bash = (command: string) => ({ tool_name: "Bash", tool_input: { command } });

describe("guard_tests hook", () => {
  it.each([
    m("it", "skip") + '("allocates", () => {})',
    m("test", "only") + '("allocates", () => {})',
    m("describe", "skip") + '("billing", () => {})',
    m("test", "fixme") + '("checkout", async () => {})',
    m("it", "todo") + '("allocates")',
    m("it", "skipIf") + '(process.env.CI)("allocates", () => {})',
    "x" + 'it("allocates", () => {})',
  ])("blocks adding a marker to a test file: %s", (added) => {
    expect(runGuard(edit("src/server/billing/cycle.test.ts", "", added))).toBe(2);
  });

  it("blocks markers in e2e specs too", () => {
    const added = m("test", "skip") + '("x", () => {})';
    expect(runGuard(edit("e2e/checkout.spec.ts", "", added))).toBe(2);
  });

  it("allows normal edits to test files", () => {
    expect(runGuard(edit("tests/allocation.test.ts", "", 'it("allocates", () => {})'))).toBe(0);
  });

  it("allows removing an existing marker", () => {
    const before = m("it", "skip") + '("a", f)';
    expect(runGuard(edit("tests/a.test.ts", before, 'it("a", f)'))).toBe(0);
  });

  it("ignores marker-like text outside test files", () => {
    expect(runGuard(edit("src/lib/money.ts", "", m("it", "skip")))).toBe(0);
  });

  it.each([
    ["rm", "tests/allocation.test.ts"],
    ["git rm -r", "tests"],
    ["rm -rf", "e2e"],
    ["ls && rm", "src/a.test.ts"],
  ])("blocks deleting tests: %s %s", (verb, target) => {
    expect(runGuard(bash(`${verb} ${target}`))).toBe(2);
  });

  it("allows unrelated shell commands", () => {
    expect(runGuard(bash("pnpm test"))).toBe(0);
    expect(runGuard(bash("rm -rf .next"))).toBe(0);
  });
});
