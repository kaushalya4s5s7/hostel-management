import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

/**
 * The public policy pages (review-round-1 AC8): `/privacy` and `/terms` answer signed out, each
 * with one `h1`, pass axe and do not scroll sideways at 320 and 1280 px, and are linked from the
 * landing page footer and from sign-up.
 */
const PAGES = [
  ["/privacy", "Privacy policy", "Terms of use", "/terms"],
  ["/terms", "Terms of use", "Privacy policy", "/privacy"],
] as const;

for (const [path, title, otherLabel, otherPath] of PAGES) {
  // AC8
  test(`${path} is public, has one h1 and links to the other policy`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    await expect(page.getByText(/^Last updated \d+ \w+ \d{4}$/)).toBeVisible();

    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const { violations } = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(
        violations.filter((v) => v.impact === "serious" || v.impact === "critical"),
        `${path} at ${width} px`,
      ).toEqual([]);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${path} at ${width} px`).toBeLessThanOrEqual(0);
    }

    await page
      .getByRole("navigation", { name: "Policies" })
      .getByRole("link", { name: otherLabel })
      .click();
    await expect(page).toHaveURL(new RegExp(`${otherPath}$`));
  });
}

// AC8
test("the landing footer and the sign-up page link to both policies", async ({ page }) => {
  await page.goto("/");
  const footer = page.getByRole("navigation", { name: "Footer" });
  await expect(footer.getByRole("link", { name: "Privacy policy" })).toHaveAttribute(
    "href",
    "/privacy",
  );
  await expect(footer.getByRole("link", { name: "Terms of use" })).toHaveAttribute(
    "href",
    "/terms",
  );

  await page.goto("/sign-up");
  await expect(page.getByRole("link", { name: "Terms of use" })).toHaveAttribute("href", "/terms");
  await expect(page.getByRole("link", { name: "Privacy policy" })).toHaveAttribute(
    "href",
    "/privacy",
  );
});
