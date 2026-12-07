import { expect, ORG, pageAs, ROLES, seriousViolations, test, type RoleKey } from "./support";
import type { Page } from "@playwright/test";

/**
 * Who can see what, on the live site: the six demo buttons and the "Demo data" banner (AC8),
 * refusals as the app really answers them (403 "Not available" where the role exists but may
 * not act, 404 where the page does not exist for it), and axe on one page per section at 320
 * and 1280 px (AC11). The sessions are the ones the setup project saved: nothing here signs in.
 */

const banner = (page: Page) => page.getByRole("note").filter({ hasText: "Demo data." });

// AC8
test("the sign-in page offers the six demo buttons", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL });
  const page = await context.newPage();
  try {
    await page.goto("/sign-in");
    await expect(page.getByRole("heading", { name: "Try the demo" })).toBeVisible();
    for (const { label } of ROLES) {
      await expect(page.getByRole("button", { name: `Try the demo as ${label}` })).toBeVisible();
    }
    await expect(page.getByRole("button", { name: /Try the demo as/ })).toHaveCount(6);
  } finally {
    await context.close();
  }
});

// AC8
for (const { key, label, home } of ROLES) {
  test(`${label}'s demo session lands on its home with the Demo data banner`, async ({
    browser,
  }) => {
    const { context, page } = await pageAs(browser, key);
    try {
      await page.goto(key === "resident" ? "/portal" : ORG);
      await expect(page).toHaveURL(home);
      await expect(banner(page)).toBeVisible();
      expect(page.url()).not.toContain("/account/security/setup");
    } finally {
      await context.close();
    }
  });
}

// AC11
const REFUSALS: { role: RoleKey; path: string; status: number; text: string }[] = [
  { role: "resident", path: `${ORG}/residents`, status: 404, text: "Page not found" },
  { role: "resident", path: `${ORG}/billing`, status: 404, text: "Page not found" },
  { role: "maintenance", path: `${ORG}/billing`, status: 403, text: "Not available" },
  { role: "maintenance", path: `${ORG}/payments`, status: 403, text: "Not available" },
  { role: "maintenance", path: `${ORG}/payments/new`, status: 403, text: "Not available" },
  { role: "warden", path: `${ORG}/billing`, status: 403, text: "Not available" },
  { role: "accountant", path: `${ORG}/staff`, status: 404, text: "Page not found" },
];
for (const { role, path, status, text } of REFUSALS) {
  test(`${role} on ${path.replace(ORG, "")} is refused with ${status}`, async ({ browser }) => {
    const { context, page } = await pageAs(browser, role);
    try {
      const response = await page.goto(path);
      expect(response?.status()).toBe(status);
      await expect(page.getByRole("heading", { level: 1, name: text })).toBeVisible();
    } finally {
      await context.close();
    }
  });
}

// AC11
for (const { key, label } of ROLES) {
  test(`${label} on another organisation's slug gets 404`, async ({ browser }) => {
    const { context, page } = await pageAs(browser, key);
    try {
      for (const path of [
        "/o/other-hostels",
        "/o/other-hostels/residents",
        "/o/other-hostels/billing",
      ]) {
        const response = await page.goto(path);
        expect(response?.status(), path).toBe(404);
        await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
      }
    } finally {
      await context.close();
    }
  });
}

// AC11: one page per section of the staff shell, and the resident portal.
const STAFF_PAGES = [
  ["Overview", ""],
  ["Properties", "/properties"],
  ["Residents", "/residents"],
  ["Staff", "/staff"],
  ["Activity", "/activity"],
  ["Maintenance", "/maintenance"],
  ["Billing", "/billing"],
  ["Payments", "/payments"],
  ["Checkout", "/checkout"],
  ["Reports", "/reports"],
  ["Announcements", "/announcements"],
  ["Inbox", "/inbox"],
  ["Imports", "/imports"],
  ["Plan", "/plan"],
  ["Account", "/account"],
] as const;
const PORTAL_PAGES = [
  ["Home", "/portal"],
  ["Room", "/portal/room"],
  ["Invoices", "/portal/invoices"],
  ["Payments", "/portal/payments"],
  ["Complaints", "/portal/complaints"],
  ["Documents", "/portal/documents"],
  ["Inbox", "/portal/inbox"],
  ["Profile", "/portal/profile"],
] as const;

for (const width of [320, 1280]) {
  test(`axe at ${width} px: every section of the staff shell (owner)`, async ({ browser }) => {
    const { context, page } = await pageAs(browser, "owner", { width, height: 900 });
    try {
      for (const [section, path] of STAFF_PAGES) {
        await page.goto(`${ORG}${path}`);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
        await page.waitForLoadState("networkidle");
        expect(await seriousViolations(page), `${section} at ${width} px`).toEqual([]);
      }
    } finally {
      await context.close();
    }
  });

  test(`axe at ${width} px: the resident portal and the sign-in page`, async ({ browser }) => {
    const { context, page } = await pageAs(browser, "resident", { width, height: 900 });
    const signedOut = await browser.newContext({
      baseURL: process.env.E2E_BASE_URL,
      viewport: { width, height: 900 },
    });
    try {
      for (const [section, path] of PORTAL_PAGES) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
        await page.waitForLoadState("networkidle");
        expect(await seriousViolations(page), `portal ${section} at ${width} px`).toEqual([]);
      }
      const signIn = await signedOut.newPage();
      await signIn.goto("/sign-in");
      await expect(signIn.getByRole("heading", { name: "Try the demo" })).toBeVisible();
      expect(await seriousViolations(signIn), `sign-in at ${width} px`).toEqual([]);
    } finally {
      await context.close();
      await signedOut.close();
    }
  });
}

// AC11: the resident's documents page.
test("a resident reads their documents page and downloads a document", async ({ browser }) => {
  const { context, page } = await pageAs(browser, "resident");
  try {
    await page.goto("/portal/documents");
    await expect(page.getByRole("heading", { level: 1, name: "Documents" })).toBeVisible();
    const link = page.getByRole("link", { name: /^Download / }).first();
    await expect(link).toBeVisible();
    const file = await page.request.get((await link.getAttribute("href")) ?? "");
    expect(file.status()).toBe(200);
  } finally {
    await context.close();
  }
});
