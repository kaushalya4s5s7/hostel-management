import { expect, ORG, pageAs, test } from "./support";

/**
 * Money journeys, as the accountant (PRD §9): a billing run for the property and an invoice
 * PDF; a cash payment and its receipt. Re-runnable: a run that has nothing left to bill opens
 * the existing one, and every payment is a small cash receipt on an existing resident.
 */

// AC11
test("an accountant starts a billing run, reads the invoices and downloads an invoice PDF", async ({
  browser,
}) => {
  const { context, page } = await pageAs(browser, "accountant");
  try {
    await page.goto(`${ORG}/billing`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { level: 1, name: "Billing" })).toBeVisible();
    await page.getByRole("button", { name: "Start run" }).click();
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByRole("dialog").locator("[aria-live=polite]")).not.toBeEmpty();
    await page.getByRole("dialog").getByRole("button", { name: "Start run" }).click();
    await expect(page).toHaveURL(/\/billing\/runs\//);
    await expect(page.getByRole("heading", { level: 2, name: /^Completed/ })).toBeVisible();
    await expect(page.getByText("Invoices issued")).toBeVisible();

    await page.getByRole("link", { name: "See the invoices" }).click();
    await page
      .getByRole("link", { name: /^INV-\d+/ })
      .first()
      .click();
    await expect(page.getByRole("link", { name: "Download PDF" })).toBeVisible();
    const href = await page.getByRole("link", { name: "Download PDF" }).getAttribute("href");
    const pdf = await page.request.get(href ?? "");
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toContain("application/pdf");
    expect((await pdf.body()).subarray(0, 4).toString()).toBe("%PDF");
  } finally {
    await context.close();
  }
});

// AC11
test("an accountant records a cash payment and downloads its receipt", async ({ browser }) => {
  const { context, page } = await pageAs(browser, "accountant");
  try {
    await page.goto(`${ORG}/payments/new`);
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Resident's name").fill("Ananya");
    await page.getByRole("button", { name: "Search" }).click();
    await page.getByRole("link", { name: /^Ananya Nair/ }).click();
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Amount (₹)").fill("100");
    await page.getByLabel("Note (optional)").fill("Live journey payment");
    await page.getByRole("button", { name: "Record payment" }).click();
    await expect(page.getByRole("heading", { level: 1, name: /^RCT-\d+ Received/ })).toBeVisible();
    await expect(page.getByText("Ananya Nair").first()).toBeVisible();

    const href = await page.getByRole("link", { name: "Download receipt" }).getAttribute("href");
    const pdf = await page.request.get(href ?? "");
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toContain("application/pdf");
    expect((await pdf.body()).subarray(0, 4).toString()).toBe("%PDF");

    await page.goto(`${ORG}/payments`);
    await expect(page.getByRole("link", { name: /^RCT-\d+/ }).first()).toBeVisible();
  } finally {
    await context.close();
  }
});
