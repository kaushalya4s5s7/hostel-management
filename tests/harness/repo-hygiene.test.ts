import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// AGENTS.md "Never": secrets are never committed. Only the value-less template is tracked.
function isIgnored(path: string): boolean {
  try {
    execFileSync("git", ["check-ignore", "-q", "--no-index", path]);
    return true;
  } catch {
    return false;
  }
}

describe("repository hygiene", () => {
  it.each([".env", ".env.local", ".env.production", ".env.test.local"])(
    "keeps %s out of git",
    (file) => {
      expect(isIgnored(file)).toBe(true);
    },
  );

  it("tracks .env.example so every variable is documented without values", () => {
    expect(isIgnored(".env.example")).toBe(false);
  });

  it("keeps harness state out of git", () => {
    expect(isIgnored(".claude/.state/last-green")).toBe(true);
  });

  // Retro R19: local build/server logs were committed once; logs can carry environment details.
  it("keeps log files out of git, and none is tracked", () => {
    expect(isIgnored("build.log")).toBe(true);
    expect(isIgnored("e2e/start.log")).toBe(true);
    const tracked = execFileSync("git", ["ls-files", "*.log", "**/*.log"], { encoding: "utf8" });
    expect(tracked.trim()).toBe("");
  });
});
