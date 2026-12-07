import { expect, ORG, pageAs, test } from "./support";

/**
 * The owner's overview journeys: the dashboard and a report export, the plan page and the
 * organisation export (feature 10 and the account pages). Nothing here changes records other
 * than the export files themselves.
 */

// AC11
test("an owner reads the dashboard, opens a report and exports it as CSV", async ({ browser }) => {
  const { context, page } = await pageAs(browser, "owner");
  try {
    await page.goto(ORG);
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Today" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.getByRole("link", { name: /^Occupancy:/ }).click();
    await expect(page).toHaveURL(/\/reports\/occupancy$/);
    await expect(page.getByRole("heading", { level: 1, name: "Occupancy" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Export as").selectOption({ label: "CSV" });
    await page.getByRole("button", { name: "Export", exact: true }).click();

    await page.goto(`${ORG}/reports/exports`);
    await expect(page.getByRole("heading", { level: 1, name: "Your exports" })).toBeVisible();
    const download = page.locator("a[href^='/api/exports/']").first();
    await expect(download).toBeVisible({ timeout: 30_000 });
    const file = await page.request.get((await download.getAttribute("href")) ?? "");
    expect(file.status()).toBe(200);
    expect((await file.body()).length).toBeGreaterThan(0);
  } finally {
    await context.close();
  }
});

// AC11
test("an owner reads the plan and usage page", async ({ browser }) => {
  const { context, page } = await pageAs(browser, "owner");
  try {
    await page.goto(`${ORG}/plan`);
    await expect(page.getByRole("heading", { level: 1, name: "Plan and usage" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Usage" })).toBeVisible();
    await expect(page.getByText(/^\d+ of \d+ used$/).first()).toBeVisible();
  } finally {
    await context.close();
  }
});

// AC11
test("an owner prepares the organisation export and downloads the zip", async ({ browser }) => {
  const { context, page } = await pageAs(browser, "owner");
  try {
    await page.goto(`${ORG}/account`);
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Prepare export" }).click();
    const download = page.locator("a[href^='/api/org-exports/']").first();
    await expect(download).toBeVisible({ timeout: 30_000 });
    const file = await page.request.get((await download.getAttribute("href")) ?? "");
    expect(file.status()).toBe(200);
    expect(file.headers()["content-type"]).toContain("zip");
  } finally {
    await context.close();
  }
});
