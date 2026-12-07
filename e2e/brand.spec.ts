import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { adminDatabaseUrl } from "../tests/support/database";
import { clientContext, signUpVerifiedOwner } from "./support/accounts";

/** brand-jostel: the tab icon, the landing's display type, Sign out in the headers, auth pages. */

async function seriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => ({
      id: violation.id,
      targets: violation.nodes.map((n) => n.target.join(" ")),
    }));
}

// AC1, AC2
test("the title is Jostel and the tab icon is served", async ({ page, request }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Jostel");
  const hrefs = await page
    .locator('link[rel="icon"]')
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(hrefs.join(" ")).toContain("/icon.svg");
  expect(hrefs.join(" ")).not.toContain("favicon.ico");
  const icon = await request.get("/icon.svg");
  expect(icon.status()).toBe(200);
  expect(icon.headers()["content-type"]).toContain("image/svg+xml");
  const body = await icon.text();
  for (const colour of ["#1f6b5c", "#ffffff", "#c9a45c"]) expect(body).toContain(colour);
});

// AC3, AC5, AC6, AC7
test("landing: display h1, glass card board, photo band, one carousel, footer", async ({
  page,
}) => {
  await page.goto("/");
  const h1 = page.getByRole("heading", { level: 1 });
  // The display face carries the h1's closing line (landing redesign).
  await expect(h1.locator(".font-display")).toHaveCount(1);
  await expect(
    page.getByText("Know which bed is free, who owes rent and what needs fixing."),
  ).toBeVisible();
  await expect(page.getByText("12 of 16 beds occupied today").first()).toBeVisible();
  await expect(page.locator("main figure img")).toHaveCount(3);
  await expect(page.getByRole("group", { name: "A day with Jostel", exact: true })).toHaveCount(1);
  const next = page.getByRole("button", { name: "Next slide" });
  await expect(page.getByText("1 of 4", { exact: true })).toBeVisible();
  await next.scrollIntoViewIfNeeded();
  await next.click();
  await expect(page.getByText("2 of 4", { exact: true })).toBeVisible();
  await expect(page.locator("footer").getByText("Jostel", { exact: true }).first()).toBeVisible();
});

// AC10: the landing, light and dark, narrowest phone and desktop.
for (const theme of ["light", "dark"] as const) {
  test(`landing and sign-in pass axe in ${theme} at 320 and 1280`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      await page.evaluate((value) => window.localStorage.setItem("theme", value), theme);
      await page.reload();
      expect(await seriousViolations(page), `landing ${theme} ${width}`).toEqual([]);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow, `landing sideways scroll ${width}`).toBe(false);
      await page.goto("/sign-in");
      expect(await seriousViolations(page), `sign-in ${theme} ${width}`).toEqual([]);
      await expect(page.getByRole("button", { name: "Sign in" })).toBeInViewport();
    }
  });
}

async function makeResident(email: string): Promise<void> {
  const client = new Client({ connectionString: adminDatabaseUrl() });
  await client.connect();
  try {
    await client.query(
      `update memberships set role = 'resident' where user_id = (select id from "user" where email = lower($1))`,
      [email],
    );
  } finally {
    await client.end();
  }
}

// AC8
test("Sign out is visible in the staff header at 1280 and 320 px, and in the portal header", async ({
  browser,
}) => {
  const staffContext = await clientContext(browser);
  const staff = await staffContext.newPage();
  const residentContext = await clientContext(browser);
  const resident = await residentContext.newPage();
  try {
    const owner = await signUpVerifiedOwner(staff, "BrandStaff");
    for (const width of [1280, 320]) {
      await staff.setViewportSize({ width, height: 700 });
      await staff.goto(`/o/${owner.slug}`);
      const button = staff.getByRole("banner").getByRole("button", { name: "Sign out" });
      await expect(button).toBeVisible();
      await expect(button).toBeInViewport();
      const box = (await button.boundingBox())!;
      expect(box.y).toBeLessThan(120);
      const org = staff.getByRole("banner").getByText(owner.orgName).first();
      const orgBox = (await org.boundingBox())!;
      const overlaps =
        box.x < orgBox.x + orgBox.width &&
        orgBox.x < box.x + box.width &&
        box.y < orgBox.y + orgBox.height &&
        orgBox.y < box.y + box.height;
      expect(overlaps, `sign out overlaps the organisation at ${width}`).toBe(false);
    }

    const member = await signUpVerifiedOwner(resident, "BrandResident");
    await makeResident(member.email);
    await resident.setViewportSize({ width: 320, height: 700 });
    await resident.goto("/portal");
    await expect(
      resident.getByRole("banner").getByRole("button", { name: "Sign out" }),
    ).toBeVisible();
    await resident.getByRole("banner").getByRole("button", { name: "Sign out" }).click();
    await expect(resident).toHaveURL(/\/sign-in\?notice=signed-out$/);
  } finally {
    await staffContext.close();
    await residentContext.close();
  }
});
