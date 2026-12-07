import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { Client } from "pg";
import { adminDatabaseUrl } from "../tests/support/database";
import { clientContext, signUpVerifiedOwner } from "./support/accounts";

/**
 * App shells through the real app (identity-and-access-05, AC16): the management sidebar per
 * role, the resident portal, the 404 for a resident under /o/<slug>, axe at 320/1280 px in
 * both themes, and the keyboard path through the mobile menu and the user menu.
 *
 * Accounts: until invitations (ticket 07) and the demo seed (ticket 10) exist, each test signs
 * an owner up through the UI and then gives that membership the role under test directly in
 * the database (as the test database's administrator; the app itself still runs as app_rw).
 */

type Role = "owner" | "admin" | "warden" | "accountant" | "maintenance" | "resident";

const ROLE_LABEL: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  warden: "Warden",
  accountant: "Accountant",
  maintenance: "Maintenance",
  resident: "Resident",
};

async function setRole(email: string, role: Role): Promise<void> {
  const client = new Client({ connectionString: adminDatabaseUrl() });
  await client.connect();
  try {
    const result = await client.query(
      `update memberships set role = $2
        where user_id = (select id from "user" where email = lower($1))`,
      [email, role],
    );
    expect(result.rowCount).toBe(1);
  } finally {
    await client.end();
  }
}

/** A signed-in member of a fresh organisation in `role`, in their own browser context. */
async function signedInAs(
  browser: Browser,
  role: Role,
): Promise<{ context: BrowserContext; page: Page; slug: string; orgName: string }> {
  const context = await clientContext(browser);
  const page = await context.newPage();
  const owner = await signUpVerifiedOwner(page, ROLE_LABEL[role]);
  if (role !== "owner") await setRole(owner.email, role);
  return { context, page, slug: owner.slug, orgName: owner.orgName };
}

const sections = (page: Page) => page.getByRole("navigation", { name: "Sections" });

async function sectionNames(page: Page): Promise<string[]> {
  return sections(page)
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.textContent?.trim() ?? ""));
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

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/**
 * The sidebar per role, in order: what `managementNav` shows once every Phase 1 feature has
 * added its section (identity AC16, then each feature's own permission).
 */
const SIDEBAR = {
  owner: [
    "Overview",
    "Properties",
    "Residents",
    "Staff",
    "Activity",
    "Maintenance",
    "Billing",
    "Payments",
    "Announcements",
    "Inbox",
    "Reports",
    "Expenses",
    "Checkout",
    "Imports",
    "Account security",
  ],
  admin: [
    "Overview",
    "Properties",
    "Residents",
    "Staff",
    "Activity",
    "Maintenance",
    "Billing",
    "Payments",
    "Announcements",
    "Inbox",
    "Reports",
    "Checkout",
    "Imports",
    "Account security",
  ],
  warden: [
    "Overview",
    "Properties",
    "Residents",
    "Maintenance",
    "Announcements",
    "Inbox",
    "Reports",
    "Checkout",
    "Account security",
  ],
  accountant: [
    "Overview",
    "Properties",
    "Residents",
    "Billing",
    "Payments",
    "Inbox",
    "Reports",
    "Expenses",
    "Checkout",
    "Imports",
    "Account security",
  ],
  maintenance: ["Overview", "Properties", "Maintenance", "Inbox", "Account security"],
} as const;

// AC16: owner and admin see every section their role allows, Staff and Activity among them.
for (const role of ["owner", "admin"] as const) {
  test(`${role}: the sidebar has every section of the role, with Staff and Activity`, async ({
    browser,
  }) => {
    const { context, page, slug, orgName } = await signedInAs(browser, role);
    try {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`/o/${slug}`);
      const banner = page.getByRole("banner");
      await expect(banner.getByText(orgName)).toBeVisible();
      await expect(banner.getByText(`Role: ${ROLE_LABEL[role]}`, { exact: true })).toBeVisible();
      expect(await sectionNames(page)).toEqual([...SIDEBAR[role]]);
      await expect(sections(page).getByRole("link", { name: "Overview" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();

      // Each section's link works and becomes the current page.
      for (const [name, path] of [
        ["Staff", `/o/${slug}/staff`],
        ["Activity", `/o/${slug}/activity`],
      ] as const) {
        await sections(page).getByRole("link", { name }).click();
        await expect(page).toHaveURL(new RegExp(`${path}$`));
        await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
        await expect(sections(page).getByRole("link", { name })).toHaveAttribute(
          "aria-current",
          "page",
        );
      }
      await sections(page).getByRole("link", { name: "Account security" }).click();
      await expect(page).toHaveURL(/\/account\/security$/);
      await expect(page.getByRole("heading", { level: 1, name: "Account security" })).toBeVisible();
    } finally {
      await context.close();
    }
  });
}

// AC16: warden, accountant and maintenance see their own sections, never Staff or Activity; those
// pages are not theirs either.
for (const role of ["warden", "accountant", "maintenance"] as const) {
  test(`${role}: the sidebar has the role's sections, without Staff and Activity`, async ({
    browser,
  }) => {
    const { context, page, slug, orgName } = await signedInAs(browser, role);
    try {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`/o/${slug}`);
      const banner = page.getByRole("banner");
      await expect(banner.getByText(orgName)).toBeVisible();
      await expect(banner.getByText(`Role: ${ROLE_LABEL[role]}`, { exact: true })).toBeVisible();
      expect(await sectionNames(page)).toEqual([...SIDEBAR[role]]);
      // Staff is still the ticket 05 placeholder (404 for them); Activity answers FORBIDDEN
      // (403, identity-and-access-09, AC14).
      const staff = await page.goto(`/o/${slug}/staff`);
      expect(staff?.status()).toBe(404);
      const activity = await page.goto(`/o/${slug}/activity`);
      expect(activity?.status()).toBe(403);
    } finally {
      await context.close();
    }
  });
}

// AC16: a resident lands in the portal shell; /o/<slug> of their own organisation is a 404.
test("resident: lands in the portal with Home and Profile; /o/<slug> is a 404", async ({
  browser,
}) => {
  const { context, page, slug, orgName } = await signedInAs(browser, "resident");
  try {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto("/orgs");
    await expect(page).toHaveURL(/\/portal$/);
    await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
    await expect(page.getByText("Your hostel will appear here")).toBeVisible();
    await expect(page.getByRole("banner").getByText(orgName)).toBeVisible();

    const portalNav = page.getByRole("navigation", { name: "Portal" });
    await expect(portalNav.getByRole("link", { name: "Home" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await portalNav.getByRole("link", { name: "Profile" }).click();
    await expect(page).toHaveURL(/\/portal\/profile$/);
    await expect(page.getByRole("heading", { level: 1, name: "Profile" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Account security" })).toBeVisible();

    const response = await page.goto(`/o/${slug}`);
    expect(response?.status()).toBe(404);
    await expect(page).toHaveTitle("Page not found | Jostel");
    await expect(page.getByText(orgName)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

// AC16 (N13): no serious or critical axe violations in either theme at 320 and 1280 px, for
// the management shell (with the mobile menu open at 320) and the portal; nothing scrolls
// sideways.
test("axe: management shell and portal, light and dark, 320 and 1280 px", async ({ browser }) => {
  const owner = await signedInAs(browser, "owner");
  const resident = await signedInAs(browser, "resident");
  try {
    for (const theme of ["light", "dark"] as const) {
      for (const { page } of [owner, resident]) {
        await page.evaluate((value) => window.localStorage.setItem("theme", value), theme);
      }
      for (const width of [320, 1280]) {
        const page = owner.page;
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`/o/${owner.slug}`);
        await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`));
        await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
        expect(await seriousViolations(page), `shell ${theme} ${width}`).toEqual([]);
        await noSidewaysScroll(page);
        if (width === 320) {
          await page.getByRole("button", { name: "Menu", exact: true }).click();
          await expect(sections(page)).toBeVisible();
          expect(await seriousViolations(page), `menu ${theme} ${width}`).toEqual([]);
          await noSidewaysScroll(page);
        }

        // The user menu open (identity-and-access-08, review of 05).
        await page.goto(`/o/${owner.slug}`);
        await page.getByRole("button", { name: "Account menu" }).click();
        await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
        expect(await seriousViolations(page), `user menu ${theme} ${width}`).toEqual([]);
        await page.keyboard.press("Escape");

        const portal = resident.page;
        await portal.setViewportSize({ width, height: 900 });
        for (const [path, heading] of [
          ["/portal", "Home"],
          ["/portal/profile", "Profile"],
        ] as const) {
          await portal.goto(path);
          await expect(portal.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`));
          await expect(portal.getByRole("heading", { level: 1, name: heading })).toBeVisible();
          expect(await seriousViolations(portal), `${path} ${theme} ${width}`).toEqual([]);
          await noSidewaysScroll(portal);
        }
      }
    }
  } finally {
    await owner.context.close();
    await resident.context.close();
  }
});

// AC16 (N13): below 768 px the sidebar is behind a menu button: keyboard opens it, focus goes
// to the first section, Escape closes it and returns focus; the user menu signs out.
test("keyboard: the mobile menu and the user menu", async ({ browser }) => {
  const { context, page, slug } = await signedInAs(browser, "owner");
  try {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`/o/${slug}`);
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(sections(page)).toBeHidden();

    // Skip link first, then the menu button.
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(menu).toBeFocused();
    expect(await menu.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
    const size = await menu.boundingBox();
    expect(size?.height).toBeGreaterThanOrEqual(44);
    expect(size?.width).toBeGreaterThanOrEqual(44);

    await page.keyboard.press("Enter");
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await expect(sections(page)).toBeVisible();
    await expect(sections(page).getByRole("link", { name: "Overview" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(sections(page).getByRole("link", { name: "Properties" })).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(sections(page)).toBeHidden();
    await expect(menu).toBeFocused();

    // Choosing the current page's link closes the menu too (it doesn't navigate).
    await page.keyboard.press("Enter");
    await expect(sections(page).getByRole("link", { name: "Overview" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/o/${slug}$`));
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(sections(page)).toBeHidden();

    // Following a link closes the menu.
    await menu.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/o/${slug}/properties$`));
    await expect(menu).toHaveAttribute("aria-expanded", "false");

    // The user menu, by keyboard: open, choose Sign out; the session is gone.
    const cookie = (await context.cookies()).find((c) =>
      /^(__Secure-)?better-auth\.session_token$/.test(c.name),
    );
    expect(cookie).toBeDefined();
    const account = page.getByRole("button", { name: "Account menu" });
    await account.focus();
    await page.keyboard.press("Enter");
    const signOut = page.getByRole("menuitem", { name: "Sign out" });
    await expect(signOut).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(signOut).toBeHidden();
    await expect(account).toBeFocused();
    await page.keyboard.press("Enter");
    await signOut.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/sign-in\?notice=signed-out$/);
    await expect(page.getByText("You have been signed out.")).toBeVisible();
    // Replaying the old cookie: the session row is gone, so the server signs it out.
    const after = await context.request.get(`/o/${slug}`, {
      headers: { cookie: `${cookie!.name}=${cookie!.value}` },
      maxRedirects: 0,
    });
    expect([303, 307]).toContain(after.status());
    expect(after.headers()["location"]).toContain("/sign-in?next=");
  } finally {
    await context.close();
  }
});
