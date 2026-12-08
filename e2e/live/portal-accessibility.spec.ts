import type { Locator, Page } from "@playwright/test";
import { expect, pageAs, seriousViolations, test } from "./support";

/**
 * The resident portal on a phone and a tablet (review-round-1 AC9, resident-portal AC16 and
 * AC17, TD140): every portal page passes axe and does not scroll sideways at 375 px and 768 px,
 * and a resident pays an invoice online without touching the pointer.
 */
const PORTAL_PAGES = [
  ["Home", "/portal"],
  ["Room", "/portal/room"],
  ["Invoices", "/portal/invoices"],
  ["Payments", "/portal/payments"],
  ["Complaints", "/portal/complaints"],
  ["New complaint", "/portal/complaints/new"],
  ["Documents", "/portal/documents"],
  ["Contacts", "/portal/contacts"],
  ["Inbox", "/portal/inbox"],
  ["Profile", "/portal/profile"],
] as const;
const WIDTHS = [375, 768] as const;

async function sidewaysScroll(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}

/** Tab until `target` has the focus; fails when it is not reached in `limit` presses. */
async function tabTo(page: Page, target: Locator, limit = 80): Promise<void> {
  for (let presses = 0; presses < limit; presses += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => element === document.activeElement)) {
      // The focused control shows where the keyboard is (WCAG 2.4.7).
      const ring = await target.evaluate((element) => {
        const style = getComputedStyle(element);
        return style.outlineStyle !== "none" || style.boxShadow !== "none";
      });
      expect(ring, "the focused control has a visible focus indicator").toBe(true);
      return;
    }
  }
  throw new Error(`not reachable with Tab in ${limit} presses: ${String(target)}`);
}

for (const width of WIDTHS) {
  // AC9
  test(`portal at ${width} px: axe and no sideways scroll on every page`, async ({ browser }) => {
    const { context, page } = await pageAs(browser, "resident", { width, height: 900 });
    try {
      for (const [section, path] of PORTAL_PAGES) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
        await page.waitForLoadState("networkidle");
        expect(await seriousViolations(page), `portal ${section} at ${width} px`).toEqual([]);
        expect(await sidewaysScroll(page), `portal ${section} at ${width} px`).toBeLessThanOrEqual(
          0,
        );
      }
    } finally {
      await context.close();
    }
  });

  // AC9: the F15 payment journey, keyboard only.
  test(`portal at ${width} px: a resident pays online with the keyboard only`, async ({
    browser,
  }) => {
    const { context, page } = await pageAs(browser, "resident", { width, height: 900 });
    try {
      await page.goto("/portal/payments");
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("heading", { level: 2, name: "Pay now" })).toBeVisible();

      // A small part payment, so the journey can repeat on the same invoice.
      await tabTo(page, page.getByLabel("Amount to pay (₹), if less than the total"));
      await page.keyboard.type("1");
      await tabTo(page, page.getByRole("button", { name: "Pay now" }));
      await page.keyboard.press("Enter");

      // The provider's hosted checkout: the app's own simulated page, or Razorpay's (test mode,
      // ADR-031). Razorpay's page is theirs to make accessible and can't be paid by a script,
      // so there the journey is checked up to the hand-off, and the payment stays pending.
      await expect(page).toHaveURL(
        /\/simulated-checkout\/|^https:\/\/([a-z0-9-]+\.)?(rzp\.io|razorpay\.com)\//,
        {
          timeout: 30_000,
        },
      );
      if (!page.url().includes("/simulated-checkout/")) return;

      await expect(page.getByRole("heading", { level: 1, name: /^Pay ₹/ })).toBeVisible();
      expect(await seriousViolations(page), `checkout at ${width} px`).toEqual([]);
      await tabTo(page, page.getByRole("button", { name: "Pay", exact: true }));
      await page.keyboard.press("Enter");

      await expect(page).toHaveURL(/\/portal\/payments\//);
      await expect(page.getByRole("status").filter({ hasText: "Payment received" })).toBeVisible({
        timeout: 30_000,
      });
      expect(await seriousViolations(page), `result at ${width} px`).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
