import { expect, ORG, pageAs, stamp, test } from "./support";

/**
 * A maintenance ticket from the resident portal to resolution (PRD §9): the resident reports a
 * problem, the warden assigns it to a maintenance person, who starts and resolves it; the
 * resident confirms it is fixed. A unique title keeps the journey repeatable.
 */
test.describe.configure({ mode: "serial" });

const title = `Live journey leak ${stamp()}`;
let complaintPath = "";
let ticketPath = "";

// AC11
test("a resident reports a problem from the portal", async ({ browser }) => {
  const { context, page } = await pageAs(browser, "resident");
  try {
    await page.goto("/portal/complaints/new");
    await page.waitForLoadState("networkidle");
    await page.getByLabel("What is it about?").selectOption({ label: "Plumbing" });
    await page.getByLabel("How urgent is it?").selectOption({ label: "Normal" });
    await page.getByLabel("Title").fill(title);
    await page.getByLabel("What is wrong?").fill("The tap in the corridor keeps dripping.");
    await page.getByRole("button", { name: "Send complaint" }).click();
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    complaintPath = new URL(page.url()).pathname;
    await page.goto("/portal/complaints");
    await expect(page.getByRole("link", { name: title })).toBeVisible();
  } finally {
    await context.close();
  }
});

// AC11
test("the warden assigns it and a maintenance person starts and resolves it", async ({
  browser,
}) => {
  const warden = await pageAs(browser, "warden");
  const worker = await pageAs(browser, "maintenance");
  try {
    await warden.page.goto(`${ORG}/maintenance`);
    await warden.page.getByRole("link", { name: title }).click();
    await expect(warden.page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    ticketPath = new URL(warden.page.url()).pathname;
    await warden.page.waitForLoadState("networkidle");
    const assignTo = warden.page.getByLabel("Assign to");
    const person = await assignTo
      .locator("option", { hasText: "(maintenance)" })
      .first()
      .getAttribute("value");
    await assignTo.selectOption(person ?? "");
    await warden.page.getByRole("button", { name: "Assign", exact: true }).click();
    await expect(warden.page.getByText("Not yet assigned")).toHaveCount(0);

    await worker.page.goto(ticketPath);
    await worker.page.waitForLoadState("networkidle");
    await worker.page.getByRole("button", { name: "Start work" }).click();
    await expect(worker.page.getByText("In progress").first()).toBeVisible();
    await worker.page.getByLabel("How was it resolved?").fill("Replaced the washer.");
    await worker.page.getByRole("button", { name: "Mark resolved" }).click();
    await expect(worker.page.getByText("Resolved", { exact: true }).first()).toBeVisible();
  } finally {
    await warden.context.close();
    await worker.context.close();
  }
});

// AC11
test("the resident confirms it is fixed and the complaint closes", async ({ browser }) => {
  const { context, page } = await pageAs(browser, "resident");
  try {
    await page.goto(complaintPath);
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Yes, it is fixed" }).click();
    await expect(page.getByText("Closed", { exact: true }).first()).toBeVisible();
  } finally {
    await context.close();
  }
});
