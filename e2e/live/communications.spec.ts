import { expect, ORG, pageAs, stamp, test } from "./support";

/**
 * An announcement (feature 8, to the wardens only) and a residents import (feature 12), each
 * under a unique name so the journeys repeat.
 */

// AC11
test("an owner publishes an announcement to the wardens, who find it in their inbox", async ({
  browser,
}) => {
  const title = `Live journey notice ${stamp()}`;
  const owner = await pageAs(browser, "owner");
  const warden = await pageAs(browser, "warden");
  try {
    const page = owner.page;
    await page.goto(`${ORG}/announcements/new`);
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Demo Residency").check();
    await page.getByLabel("Warden", { exact: true }).check();
    await page.getByLabel("Title").fill(title);
    await page
      .getByLabel("Announcement", { exact: true })
      .fill("A test notice from the live suite.");
    await page.getByRole("button", { name: "Review and publish" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Publish" }).click();
    await expect(page.getByText("Announcement published.", { exact: true }).first()).toBeVisible();

    await page.goto(`${ORG}/announcements`);
    await expect(page.getByRole("link", { name: title })).toBeVisible();

    await warden.page.goto(`${ORG}/inbox`);
    await expect(warden.page.getByText(title).first()).toBeVisible();
  } finally {
    await owner.context.close();
    await warden.context.close();
  }
});

// AC11
test("an admin imports a resident from a CSV file: map, dry run, import", async ({ browser }) => {
  const label = `Live Import ${stamp()}`;
  const phone = `+9198${String(Date.now()).slice(-8)}`;
  const { context, page } = await pageAs(browser, "admin");
  try {
    await page.goto(`${ORG}/imports/new`);
    await page.waitForLoadState("networkidle");
    await page.getByLabel("What are you importing?").selectOption({ label: "Residents" });
    await page.getByLabel("File (.csv or .xlsx)").setInputFiles({
      name: "live-residents.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(`Full name,Phone\n${label},${phone}\n`),
    });
    await page.getByRole("button", { name: "Upload and continue" }).click();
    await expect(page.getByRole("heading", { name: "Map the columns" })).toBeVisible();
    await page.getByRole("button", { name: "Save the mapping" }).click();
    await page.getByRole("button", { name: "Run the dry run" }).click();
    await expect(page.getByRole("heading", { name: "Ready to review" })).toBeVisible();
    await page.getByRole("button", { name: "Import 1 ready row" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Imported" })).toBeVisible({
      timeout: 30_000,
    });

    await page.goto(`${ORG}/residents?q=${encodeURIComponent(label)}`);
    await expect(page.getByRole("link", { name: label })).toBeVisible();
  } finally {
    await context.close();
  }
});
