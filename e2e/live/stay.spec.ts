import { expect, ORG, pageAs, stamp, test } from "./support";

/**
 * The live resident journey (PRD §9): the owner adds a resident, holds a bed and cancels the
 * hold, assigns a bed and checks the resident in, then gives notice; the owner settles and
 * confirms the exit. Everything happens in the demo organisation under a unique name, on
 * whichever bed is vacant, and ends with the stay ended so the journey can run again.
 */
test.describe.configure({ mode: "serial" });

const name = `Live Journey ${stamp()}`;
const phone = `+9199${String(Date.now()).slice(-8)}`;
let residentPath = "";
let checkoutPath = "";
let bedCode = "";

// AC11
test("an owner adds a resident, holds a bed, cancels the hold, assigns a bed and checks in", async ({
  browser,
}) => {
  const { context, page } = await pageAs(browser, "owner");
  try {
    await page.goto(`${ORG}/residents/new`);
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Full name").fill(name);
    await page.getByLabel("Phone", { exact: true }).first().fill(phone);
    await page.getByRole("button", { name: "Add resident" }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    residentPath = new URL(page.url()).pathname;

    // Choose the property, then the form shows its vacant beds.
    await page.getByLabel("Property", { exact: true }).selectOption({ label: "Demo Residency" });
    await page.getByRole("button", { name: "Show vacant beds" }).click();
    await expect(page.getByRole("heading", { name: "Hold a bed" })).toBeVisible();
    await page.waitForLoadState("networkidle");

    // A hold on the first vacant bed, then its cancellation.
    const holdBed = page.getByLabel("Vacant bed").first();
    await holdBed.selectOption({ index: 1 });
    await page.getByRole("button", { name: "Hold bed" }).click();
    await expect(page.getByText(/^On hold: /)).toBeVisible();
    await page.getByRole("button", { name: /^Cancel hold/ }).click();
    await page
      .getByRole("dialog")
      .getByLabel("Reason")
      .fill("Live journey: the resident changed plans");
    await page.getByRole("button", { name: "Cancel it" }).click();
    await expect(page.getByText(/^On hold: /)).toHaveCount(0);

    // Assign a bed (arrives today), then check in.
    await page.getByLabel("Property", { exact: true }).selectOption({ label: "Demo Residency" });
    await page.getByRole("button", { name: "Show vacant beds" }).click();
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Vacant bed").last().selectOption({ index: 1 });
    await page.getByLabel("Monthly rent (₹)").fill("9000");
    await page.getByLabel("Deposit (₹)").fill("9000");
    await page.getByRole("button", { name: "Assign bed" }).click();
    await expect(page.getByText(/^Expected arrival: /)).toBeVisible();
    await page.getByRole("button", { name: "Check in", exact: true }).click();
    // A stay can't end on the day it began, so the owner backdates the arrival by five days.
    const arrival = page.getByLabel("Arrival date");
    const today = new Date(`${await arrival.inputValue()}T00:00:00Z`);
    today.setUTCDate(today.getUTCDate() - 5);
    await arrival.fill(today.toISOString().slice(0, 10));
    await page.getByLabel("The resident acknowledged the house rules").check();
    await page.getByRole("button", { name: "Confirm check-in" }).click();
    const current = page.getByText(/^Current bed: /);
    await expect(current).toBeVisible();
    bedCode = /bed (\S+)$/.exec((await current.innerText()).trim())?.[1] ?? "";
    expect(bedCode).not.toBe("");
    residentPath = new URL(page.url()).pathname;
  } finally {
    await context.close();
  }
});

// AC11
test("the warden records the notice and prepares the settlement; the owner confirms the exit and approves it", async ({
  browser,
}) => {
  const warden = await pageAs(browser, "warden");
  const owner = await pageAs(browser, "owner");
  try {
    const page = warden.page;
    await page.goto(residentPath);
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Record notice" }).click();
    await page.getByLabel("Reason for recording it on their behalf").fill("Live journey notice");
    await page.getByRole("dialog").getByRole("button", { name: "Record notice" }).click();
    await expect(page.getByText("Notice recorded.", { exact: true }).first()).toBeVisible();
    await page.getByRole("link", { name: "Open checkout for this stay" }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByText(/Given .* by staff/)).toBeVisible();
    checkoutPath = new URL(page.url()).pathname;
    await page.waitForLoadState("networkidle");

    // The settlement: a draft with one deduction, then submitted for approval.
    await page.getByRole("button", { name: "Add checklist item" }).click();
    await page.getByLabel("Area 1").fill("Bed and window");
    await page.getByLabel("Note 1").fill("Live journey: room left tidy");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByText("Draft", { exact: true })).toBeVisible();

    // The owner confirms the exit; the warden then submits the settlement and the owner approves.
    await owner.page.goto(checkoutPath);
    await owner.page.waitForLoadState("networkidle");
    await owner.page.getByLabel("Keys returned").check();
    await owner.page.getByRole("button", { name: "Confirm exit" }).click();
    await expect(owner.page.getByText(/Moved out on/)).toBeVisible();

    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Submit for approval" }).click();
    await expect(page.getByText("Waiting for approval", { exact: true })).toBeVisible();

    await owner.page.reload();
    await owner.page.waitForLoadState("networkidle");
    await owner.page.getByRole("button", { name: /^Approve / }).click();
    await expect(owner.page.getByText("Closed", { exact: true })).toBeVisible();
  } finally {
    await warden.context.close();
    await owner.context.close();
  }
});

// AC11
test("the board shows the bed as cleaning after the exit; the warden makes it ready again", async ({
  browser,
}) => {
  const { context, page } = await pageAs(browser, "warden");
  try {
    await page.goto(`${ORG}/properties`);
    await page.getByRole("link", { name: "Demo Residency" }).click();
    await page.waitForLoadState("networkidle");
    await page.getByLabel("State", { exact: true }).selectOption({ label: "Cleaning" });
    await page.getByRole("button", { name: "Apply filters" }).click();
    const change = page.getByRole("button", { name: `Change condition of bed ${bedCode}` });
    await expect(change).toBeVisible();
    await page.waitForLoadState("networkidle");
    await change.click();
    await page.getByRole("dialog").getByLabel("Condition").selectOption({ label: "Ready" });
    await page
      .getByRole("dialog")
      .getByLabel("Reason")
      .fill("Live journey: cleaned after the exit");
    await page.getByRole("button", { name: "Save condition" }).click();
    await expect(page.getByText(`Bed ${bedCode}: ready.`, { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(
      page.getByRole("button", { name: `Change condition of bed ${bedCode}` }),
    ).toHaveCount(0);
  } finally {
    await context.close();
  }
});
