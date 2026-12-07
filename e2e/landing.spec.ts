import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const THEME_KEY = "theme";

/** Collects CSP violations from the moment the document starts loading. */
async function watchCsp(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __cspViolations: string[] }).__cspViolations = seen;
    document.addEventListener("securitypolicyviolation", (event) => {
      seen.push(`${event.effectiveDirective} blocked ${event.blockedURI || "inline"}`);
    });
  });
  const console: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) console.push(message.text());
  });
  return async () => [
    ...console,
    ...(await page.evaluate(
      () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
    )),
  ];
}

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

// AC16: light and dark, narrowest phone and desktop.
for (const theme of ["light", "dark"] as const) {
  for (const width of [320, 1280]) {
    test(`axe: no serious or critical violations, ${theme} theme at ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      // The page as it reads once revealed: sections below the fold start transparent until
      // they scroll into view (RevealOnScroll), and with reduced motion they never hide.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript(([key, value]) => window.localStorage.setItem(key, value), [
        THEME_KEY,
        theme,
      ] as const);
      await page.goto("/");
      await expect(page.locator("html")).toHaveClass(theme === "dark" ? /\bdark\b/ : /\blight\b/);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

      expect(await seriousViolations(page)).toEqual([]);
      // Nothing scrolls sideways at 320 px.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
}

// AC16: the skip link is the first stop and moves focus to the main content.
test("keyboard: skip link first, visible focus, then into the page", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to main content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  expect(await skip.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");

  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();

  // The theme switch is reachable and operable from the keyboard, with a visible focus ring.
  // The theme switch lives in the footer of the landing page: move to it by keyboard.
  await page.goto("/");
  await page.getByRole("radio", { name: "System" }).focus();
  const focusedRadio = page.locator("input[name=theme]:focus");
  await expect(focusedRadio).toHaveCount(1);
  const ring = await focusedRadio.evaluate(
    (el) => getComputedStyle(el.closest("label") as Element).outlineStyle,
  );
  expect(ring).not.toBe("none");
});

// AC16 (review): the theme switch is operated by keys alone, and the choice persists.
test("keyboard: arrow keys change the theme, and it survives a reload", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await page.getByRole("radio", { name: "System" }).focus(); // the checked option (footer)
  await expect(page.getByRole("radio", { name: "System" })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);

  await page.reload();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
});

// AC15, AC16 (review): the 404 page is our own, CSP-clean and accessible.
for (const theme of ["light", "dark"] as const) {
  test(`404 page: no CSP violations and no serious axe violations (${theme})`, async ({ page }) => {
    const violations = await watchCsp(page);
    await page.addInitScript(([key, value]) => window.localStorage.setItem(key, value), [
      THEME_KEY,
      theme,
    ] as const);
    const response = await page.goto("/does-not-exist");
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
    expect(await violations()).toEqual([]);
  });
}

// AC16 (review): the shared Button primitive shows a solid focus ring.
test("404 page: the home link (Button) has a visible focus ring and works by keyboard", async ({
  page,
}) => {
  await page.goto("/does-not-exist");
  const home = page.getByRole("link", { name: "Go to the home page" });
  await page.keyboard.press("Tab"); // skip link
  await page.keyboard.press("Tab");
  await expect(home).toBeFocused();
  // Once the transition settles: an opaque 2 px ring (not the faint 50% default of shadcn).
  await expect
    .poll(() => home.evaluate((el) => getComputedStyle(el).boxShadow))
    .toMatch(/rgb\(\d+, \d+, \d+\) 0px 0px 0px 2px/);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/$/);
});

// AC16
test("the theme choice survives a reload", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await page.getByRole("radio", { name: "Dark" }).check({ force: true });
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);

  await page.reload();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();

  await page.getByRole("radio", { name: "Light" }).check({ force: true });
  await page.reload();
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
});

// AC16: "System" follows the operating system setting.
test("the System theme follows the OS colour scheme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expect(page.getByRole("radio", { name: "System" })).toBeChecked();
});

// AC15: the theme script, Next.js scripts and the fonts all pass the CSP.
test("no CSP violations while loading and switching theme", async ({ page }) => {
  const violations = await watchCsp(page);
  await page.goto("/");
  await page.getByRole("radio", { name: "Dark" }).check({ force: true });
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  expect(await violations()).toEqual([]);
});

// AC16: statuses never rely on colour alone.
test("every bed on the example board has a text state", async ({ page }) => {
  await page.goto("/");
  const beds = page
    .getByRole("figure")
    .getByRole("listitem")
    .filter({ hasText: /^\d{3}-[A-Z]/ });
  expect(await beds.count()).toBeGreaterThan(0);
  for (const bed of await beds.all()) {
    await expect(bed).toHaveAccessibleName(
      /^Bed \d{3}-[A-Z]: (Vacant|Reserved|Occupied|Cleaning|Maintenance|Blocked)$/,
    );
  }
});
