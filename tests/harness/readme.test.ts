import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ORG_ROLES } from "@/lib/roles";
import { envKeys } from "@/server/env";

/**
 * The README is the evaluator's entry point (release-04, AC9): what it says must be true of the
 * repository. The configuration table equals the env schema, the live link is the deployed
 * origin, the demo names every role, every finished feature has a bullet, every command it
 * tells a reader to run exists, and "Deploy" names every AWS resource.
 */
const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");
const readme = read("README.md");

/** The text under a `## heading`, up to the next `## `. */
function section(title: string): string {
  const lines = readme.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${title}`);
  expect(start, `README has a "## ${title}" section`).toBeGreaterThanOrEqual(0);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return rest.slice(0, end === -1 ? undefined : end).join("\n");
}

/** The cells of every body row of the Markdown tables in a text. */
function tableRows(text: string): string[][] {
  return text
    .split("\n")
    .filter((line) => line.startsWith("|") && !/^\|\s*:?-{3,}/.test(line))
    .map((line) =>
      line
        .replace(/\\\|/g, "\u0000")
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.replace(/\u0000/g, "|").trim()),
    );
}

describe("README (AC9)", () => {
  // AC9
  it("lists exactly the keys of the env schema, each with a default and a meaning", () => {
    const rows = tableRows(section("Configuration")).filter((row) => row[0]?.startsWith("`"));
    const listed = new Map<string, string[]>();
    for (const row of rows) {
      expect(row, `row ${row[0]}`).toHaveLength(3);
      const [names, fallback, meaning] = row as [string, string, string];
      expect(fallback.length, `${names} has a default or "required"`).toBeGreaterThan(0);
      expect(meaning.length, `${names} has a meaning`).toBeGreaterThan(10);
      for (const match of names.matchAll(/`([A-Z][A-Z0-9_]+)`/g)) listed.set(match[1]!, row);
    }
    const missing = envKeys.filter((key) => !listed.has(key));
    expect(missing, "keys of src/server/env.ts missing from the README").toEqual([]);
    // The only rows outside the schema are the database tooling's own variables.
    const extra = [...listed.entries()]
      .filter(([key, row]) => !envKeys.includes(key) && row[1] !== "tooling")
      .map(([key]) => key);
    expect(extra, "README keys that src/server/env.ts does not declare").toEqual([]);
  });

  // AC9
  it("links the live app at the deployed origin", () => {
    const origin = /BETTER_AUTH_URL=(https:\/\/[a-z0-9.-]+)/.exec(read("amplify.yml"))?.[1];
    expect(origin).toBeDefined();
    expect(readme).toContain(`[Live app](${origin})`);
    expect(section("Try the demo")).toContain(origin!);
  });

  // AC9
  it("names every organisation role under Try the demo, and the nightly reset", () => {
    const demo = section("Try the demo");
    for (const role of ORG_ROLES) {
      const label = role.charAt(0).toUpperCase() + role.slice(1);
      expect(demo, `Try the demo names ${label}`).toMatch(new RegExp(`\\*\\*${label}\\*\\*`));
    }
    expect(demo).toMatch(/resets? every night/);
  });

  // AC9
  it("has one Features bullet per approved spec whose plan is resolved", () => {
    const bullets = section("Features")
      .split("\n")
      .flatMap((line) => {
        const match = /^- \*\*[^*]+\*\* \(([a-z0-9-]+(?:, [a-z0-9-]+)*)\)/.exec(line);
        return match ? [match[1]!.split(", ")] : [];
      });
    const named = bullets.flat();
    const finished: string[] = [];
    for (const file of readdirSync(join(root, "docs/specs"))) {
      if (!file.endsWith(".md") || file === "README.md") continue;
      const slug = file.replace(/\.md$/, "");
      if (!/^status: approved$/m.test(read(`docs/specs/${file}`))) continue;
      const plan = join(root, "docs/plans", slug);
      if (!existsSync(plan)) continue;
      const tickets = readdirSync(plan).filter((name) => /^\d\d-.*\.md$/.test(name));
      const resolved = tickets.filter((name) =>
        /^status: resolved$/m.test(read(`docs/plans/${slug}/${name}`)),
      );
      if (tickets.length > 0 && resolved.length === tickets.length) finished.push(slug);
    }
    expect(finished.length).toBeGreaterThan(10);
    expect(finished.filter((slug) => !named.includes(slug))).toEqual([]);
    // One bullet each: no feature is described twice.
    expect(named.filter((slug, index) => named.indexOf(slug) !== index)).toEqual([]);
    // No bullet for a feature that does not exist.
    expect(named.filter((slug) => !existsSync(join(root, "docs/specs", `${slug}.md`)))).toEqual([]);
  });

  // AC9
  it("only tells the reader to run commands that exist", () => {
    const manifest = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const scripts = Object.keys(manifest.scripts);
    const builtin = ["install", "exec", "dlx"];
    let checked = 0;
    for (const title of ["How to test", "Run locally"]) {
      const blocks = [...section(title).matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]!);
      expect(blocks.length, `"${title}" shows commands`).toBeGreaterThan(0);
      for (const line of blocks.join("\n").split("\n")) {
        const command = line.replace(/#.*$/, "").trim();
        if (!command) continue;
        const pnpm = /^pnpm ([a-z0-9:-]+)/.exec(command);
        if (pnpm) {
          // A package script, a pnpm command, or a binary an installed dependency provides.
          const known =
            scripts.includes(pnpm[1]!) ||
            builtin.includes(pnpm[1]!) ||
            Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).includes(
              pnpm[1]!,
            );
          expect(known, `pnpm ${pnpm[1]} (${title})`).toBe(true);
          checked += 1;
        }
        for (const match of command.matchAll(/(?:^|\s)(scripts\/[A-Za-z0-9_./-]+)/g)) {
          expect(existsSync(join(root, match[1]!)), `${match[1]} (${title})`).toBe(true);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(6);
  });

  // AC9
  it("names every AWS resource under Deploy: Stage 0 and R1 to R11", () => {
    const deploy = section("Deploy");
    for (const name of [
      "hostel-db",
      "hostel-rds",
      "hostel/prod/migration-url",
      "hostel/prod/database-url",
      "hostel/prod/better-auth-secret",
      "hostel/prod/job-runner-secret",
      "hostel-management",
      "hostel-amplify-service",
      "hostel-amplify-compute",
      "SES",
      "S3",
    ]) {
      expect(deploy, `Deploy names ${name}`).toContain(name);
    }
    const numbered = tableRows(deploy).map((row) => row[0]);
    for (let n = 1; n <= 11; n += 1) expect(numbered, `Deploy lists R${n}`).toContain(`R${n}`);
    for (const name of [
      "hostel-jobs-trigger",
      "hostel-jobs-run",
      "hostel-demo-reset",
      "hostel-scheduler-invoke",
      "hostel-edge",
      "hostel-alerts",
      "hostel-ready",
      "hostel-monthly",
    ]) {
      expect(deploy, `Deploy names ${name}`).toContain(name);
    }
    expect(deploy).toMatch(/rotate/i);
    expect(deploy).toMatch(/restore/i);
  });

  // AC9
  it("has the sections an evaluator looks for, in order", () => {
    const titles = readme
      .split("\n")
      .filter((line) => line.startsWith("## "))
      .map((line) => line.slice(3).trim());
    const wanted = [
      "Try the demo",
      "Features",
      "How to test",
      "Run locally",
      "Architecture",
      "How this was built",
      "Deploy",
      "Configuration",
      "Backups and recovery",
      "Data export and account closure",
      "Security",
    ];
    expect(titles.filter((title) => wanted.includes(title))).toEqual(wanted);
  });

  // AC9
  // review-round-1 AC4: the README matches what is built and says what is not.
  it("says nothing of Phase 1 is still being built, and states what is skipped", () => {
    expect(readme).not.toMatch(/still being built/i);
    expect(readme).toMatch(/\*\*WhatsApp and SMS reminders\*\*[^\n]*\|/);
    const settlement = section("How a settlement is calculated");
    expect(settlement).toContain("Deposit invoiced");
    expect(settlement).toContain("Deposit paid");
    expect(settlement).toMatch(/never collected is never refunded/);
    const review = section("What changed after the first review");
    for (let point = 1; point <= 11; point += 1) {
      expect(review, `answers point ${point}`).toMatch(new RegExp(`^\\| ${point} \\|`, "m"));
    }
    expect(review).toContain("What is deliberately not built");
    expect(section("Try the demo")).toMatch(/Signing up with your own email/);
    expect(section("Deploy")).toContain(".github/workflows/jobs.yml");
  });

  it("no longer says anything is added as features land, and holds no address or account id", () => {
    expect(readme).not.toMatch(/added as features land/i);
    expect(readme).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    expect(readme).not.toMatch(/(?<![0-9a-f])[0-9]{12}(?![0-9a-f])/);
  });
});
