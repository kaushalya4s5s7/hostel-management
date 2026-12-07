import { execFile, spawn, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { appDatabaseUrl } from "../tests/support/database";
import { clientContext } from "./support/accounts";

/**
 * The demo through the real app (identity-and-access-10, AC18). The main test server runs with
 * DEMO_MODE unset (false): no buttons, and the demo sign-in route is 404. A second server from
 * the same build runs with DEMO_MODE=true after `pnpm db:seed-demo` has seeded the test
 * database: each "Try the demo as …" button signs in with one click and lands on that role's
 * home, owner and admin without being sent to set up MFA, and every demo page shows the "Demo
 * data" banner.
 */

const SECRET = "playwright-only-better-auth-secret-not-a-secret";
const ROLES = [
  { role: "owner", label: "Owner", home: /\/o\/demo-hostels$/ },
  { role: "admin", label: "Admin", home: /\/o\/demo-hostels$/ },
  { role: "warden", label: "Warden", home: /\/o\/demo-hostels$/ },
  { role: "accountant", label: "Accountant", home: /\/o\/demo-hostels$/ },
  { role: "maintenance", label: "Maintenance", home: /\/o\/demo-hostels$/ },
  { role: "resident", label: "Resident", home: /\/portal$/ },
] as const;

async function seriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => ({
      id: violation.id,
      targets: violation.nodes.map((node) => node.target.join(" ")),
    }));
}

const banner = (page: Page) => page.getByRole("note").filter({ hasText: "Demo data." });

// AC18: DEMO_MODE=false (the main test server).
test("without DEMO_MODE the sign-in page has no demo buttons and the demo route is 404", async ({
  page,
  request,
}) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Try the demo" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Try the demo as/ })).toHaveCount(0);

  const response = await request.post("/api/auth/demo/sign-in", { data: { role: "owner" } });
  expect(response.status()).toBe(404);
  expect(response.headers()["set-cookie"] ?? "").not.toContain("session_token");
});

test.describe("with DEMO_MODE=true", () => {
  test.describe.configure({ mode: "serial" });
  // The mailbox spec's production server takes E2E_PORT + 1.
  const port = Number(process.env.E2E_PORT ?? 3100) + 2;
  const base = `http://127.0.0.1:${port}`;
  let server: ChildProcess | undefined;

  test.beforeAll(async () => {
    // `pnpm db:seed-demo` against the test database, as the app.
    await promisify(execFile)(
      process.execPath,
      ["--import", "./scripts/ts-paths.mjs", "scripts/seed-demo.ts"],
      {
        env: {
          PATH: process.env.PATH ?? "",
          DATABASE_URL: appDatabaseUrl(),
          BETTER_AUTH_SECRET: SECRET,
          APP_ENV: "test",
          LOG_LEVEL: "warn",
          NODE_ENV: "test",
        },
      },
    );
    server = spawn("node_modules/.bin/next", ["start", "--port", String(port), "-H", "127.0.0.1"], {
      env: {
        ...process.env,
        APP_ENV: "test",
        DATABASE_URL: appDatabaseUrl(),
        BETTER_AUTH_SECRET: SECRET,
        BETTER_AUTH_URL: base,
        LOG_LEVEL: "warn",
        DEMO_MODE: "true",
      },
      stdio: "ignore",
    });
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        if ((await fetch(`${base}/api/health`)).ok) return;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) throw new Error("demo server did not start");
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  });

  test.afterAll(() => {
    server?.kill();
  });

  async function tryAs(browser: Browser, label: string) {
    const context = await clientContext(browser);
    const page = await context.newPage();
    await page.goto(`${base}/sign-in`);
    await page.getByRole("button", { name: `Try the demo as ${label}` }).click();
    return { context, page };
  }

  // AC18
  test("each button signs in as its role with one click and lands on its home, with the banner", async ({
    browser,
  }) => {
    for (const { label, home } of ROLES) {
      const { context, page } = await tryAs(browser, label);
      try {
        await expect(page).toHaveURL(home);
        // Owner and admin are not sent to set up two-step sign-in (ADR-021 demo exemption).
        expect(page.url()).not.toContain("/account/security/setup");
        await expect(banner(page)).toBeVisible();
        if (label === "Resident") {
          await expect(page.getByText("Demo Hostels").first()).toBeVisible();
          await page.getByRole("link", { name: "Profile" }).click();
          await expect(page).toHaveURL(/\/portal\/profile$/);
          await expect(banner(page)).toBeVisible();
        } else {
          await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
          await expect(page.getByRole("banner")).toContainText(label);
          if (label === "Owner") {
            // Every page of the demo organisation, not only the first.
            for (const section of ["Staff", "Activity"]) {
              await page
                .getByRole("navigation", { name: "Sections" })
                .getByRole("link", {
                  name: section,
                })
                .click();
              await expect(page.getByRole("heading", { level: 1, name: section })).toBeVisible();
              await expect(banner(page)).toBeVisible();
            }
          }
        }
      } finally {
        await context.close();
      }
    }
  });

  // AC18 (KD9): the account page doesn't offer what a demo account may not change.
  test("a demo account's security page offers no two-step set-up and lists only this session", async ({
    browser,
  }) => {
    const first = await tryAs(browser, "Admin");
    const second = await tryAs(browser, "Admin");
    try {
      await expect(second.page).toHaveURL(/\/o\/demo-hostels$/);
      await first.page.goto(`${base}/account/security`);
      await expect(first.page.getByText("This is a shared demo account")).toBeVisible();
      await expect(first.page.getByRole("link", { name: "Set up two-step sign-in" })).toHaveCount(
        0,
      );
      await expect(first.page.getByRole("button", { name: /^End session/ })).toHaveCount(1);
      await expect(first.page.getByText("This device", { exact: true })).toBeVisible();

      await first.page.goto(`${base}/account/security/setup`);
      await expect(first.page.getByText("can't be set up on it")).toBeVisible();
      await expect(first.page.getByLabel("Password")).toHaveCount(0);
    } finally {
      await first.context.close();
      await second.context.close();
    }
  });

  // N13: the demo buttons and the banner pass axe in both themes at 320 and 1280 px.
  test("axe: sign-in with demo buttons and a demo page with the banner, light and dark", async ({
    browser,
  }) => {
    const { context, page } = await tryAs(browser, "Warden");
    const signedOut = await (await clientContext(browser)).newPage();
    try {
      await expect(page).toHaveURL(/\/o\/demo-hostels$/);
      for (const theme of ["light", "dark"] as const) {
        for (const view of [page, signedOut]) {
          await view.goto(`${base}/sign-in`);
          await view.evaluate((value) => window.localStorage.setItem("theme", value), theme);
        }
        for (const width of [320, 1280]) {
          await signedOut.setViewportSize({ width, height: 900 });
          await signedOut.goto(`${base}/sign-in`);
          await expect(signedOut.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`));
          await expect(signedOut.getByRole("heading", { name: "Try the demo" })).toBeVisible();
          expect(await seriousViolations(signedOut), `sign-in ${theme} ${width}`).toEqual([]);

          await page.setViewportSize({ width, height: 900 });
          await page.goto(`${base}/o/demo-hostels`);
          await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`));
          await expect(banner(page)).toBeVisible();
          expect(await seriousViolations(page), `demo page ${theme} ${width}`).toEqual([]);
        }
      }
    } finally {
      await context.close();
      await signedOut.context().close();
    }
  });
});
