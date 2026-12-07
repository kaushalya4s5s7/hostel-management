import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { Client } from "pg";
import { adminDatabaseUrl } from "../tests/support/database";
import { clientContext, signUpVerifiedOwner } from "./support/accounts";

/**
 * The activity page through the real app (identity-and-access-09, AC14): an owner sees the
 * `organization.created` entry their sign-up wrote, as a table at 1280 px and as a list at
 * 320 px; GET filters and pagination links; bad parameters give an inline error state; a warden
 * gets the 403 page and no Activity link; axe in both themes at 320 and 1280 px; the keyboard
 * path through the filters and the page links.
 *
 * Extra entries (for pagination) and the warden role are set up in SQL as the test database's
 * administrator, as in shells.spec.ts, until invitations (ticket 07) exist.
 */

async function sql<T extends Record<string, unknown>>(text: string, values: unknown[]) {
  const client = new Client({ connectionString: adminDatabaseUrl() });
  await client.connect();
  try {
    return await client.query<T>(text, values);
  } finally {
    await client.end();
  }
}

async function signedInOwner(
  browser: Browser,
  label = "Owner",
): Promise<{ context: BrowserContext; page: Page; slug: string; email: string }> {
  const context = await clientContext(browser);
  const page = await context.newPage();
  const owner = await signUpVerifiedOwner(page, label);
  return { context, page, slug: owner.slug, email: owner.email };
}

/** `count` older entries by the organisation's owner, one minute apart. */
async function addEntries(slug: string, count: number): Promise<void> {
  const result = await sql(
    `insert into audit_log (org_id, actor_user_id, actor_role, action, entity_type, entity_id,
                            request_id, created_at)
     select o.id, m.user_id, 'owner', 'invitation.created', 'invitation', gen_random_uuid()::text,
            'req-e2e-' || n, now() - make_interval(mins => n)
       from organizations o
       join memberships m on m.org_id = o.id and m.role = 'owner'
       cross join generate_series(1, $2::int) as n
      where o.slug = $1`,
    [slug, count],
  );
  expect(result.rowCount).toBe(count);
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

const table = (page: Page) => page.getByRole("table");
const list = (page: Page) => page.getByRole("list", { name: "Activity entries, newest first" });

// AC14: the owner's sign-up wrote `organization.created`, then TOTP enrolment `mfa.enabled`
// (AC6); newest first, with the owner's name and email, the time in IST and the request id, as a
// table at 1280 px and a list at 320 px.
test("owner: sees the organisation-created entry, as a table and as a list", async ({
  browser,
}) => {
  const { context, page, slug, email } = await signedInOwner(browser);
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    const response = await page.goto(`/o/${slug}/activity`);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeVisible();
    await expect(table(page)).toBeVisible();
    await expect(list(page)).toBeHidden();
    const rows = table(page).getByRole("row");
    await expect(rows).toHaveCount(3); // header + MFA turned on + organisation created
    await expect(rows.nth(1).getByRole("cell").nth(1)).toContainText("MFA turned on");
    const row = rows.nth(2);
    await expect(row.getByRole("cell").nth(1)).toContainText("Organisation created");
    await expect(row.getByRole("cell").nth(2)).toContainText("Owner");
    await expect(row.getByRole("cell").nth(2)).toContainText(email.toLowerCase());
    await expect(row.getByRole("cell").nth(2)).toContainText("as Owner");
    await expect(row.getByRole("cell").nth(0)).toContainText(/ IST$/);
    await expect(row.getByRole("cell").nth(3)).toContainText(/organization/i);
    await expect(row.getByRole("cell").nth(5)).not.toHaveText("None");

    await page.setViewportSize({ width: 320, height: 800 });
    await expect(table(page)).toBeHidden();
    await expect(list(page)).toBeVisible();
    await expect(
      list(page).getByRole("heading", { level: 2, name: "Organisation created" }),
    ).toBeVisible();
    await noSidewaysScroll(page);
  } finally {
    await context.close();
  }
});

// AC14: filters by a GET form (no JavaScript needed), 20 per page with page links.
test("owner: filters and pages through entries", async ({ browser }) => {
  const { context, page, slug } = await signedInOwner(browser);
  try {
    await addEntries(slug, 25);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/o/${slug}/activity`);
    const entries = table(page).locator("tbody tr");
    await expect(entries).toHaveCount(20);
    await expect(page.getByRole("navigation", { name: "Pages" })).toContainText("Page 1");
    await page.getByRole("link", { name: "Older entries" }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${slug}/activity\\?page=2$`));
    await expect(entries).toHaveCount(7); // 25 added + organisation created + MFA turned on
    await expect(page.getByRole("link", { name: "Older entries" })).toHaveCount(0);
    await page.getByRole("link", { name: "Newer entries" }).click();
    await expect(entries).toHaveCount(20);

    await page.getByLabel("Action").selectOption({ label: "Organisation created" });
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page).toHaveURL(/action=organization\.created/);
    await expect(entries).toHaveCount(1);
    await expect(page.getByLabel("Action")).toHaveValue("organization.created");

    await page.getByLabel("Action").selectOption({ label: "MFA turned on" });
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(entries).toHaveCount(1);

    await page.getByLabel("Action").selectOption({ label: "MFA turned off" });
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(
      page.getByRole("heading", { level: 2, name: "No entries match these filters" }),
    ).toBeVisible();

    await page.getByLabel("Action").selectOption({ label: "All actions" });
    await page.getByLabel("Person").selectOption({ index: 1 });
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page).toHaveURL(/actor=/);
    await expect(entries).toHaveCount(20);
    await page.getByRole("link", { name: "Clear filters" }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${slug}/activity$`));
  } finally {
    await context.close();
  }
});

// AC14: bad parameters, including another organisation's member as the actor, give an inline
// error state (VALIDATION_FAILED), never a crash and never their entries.
test("owner: bad parameters show an inline error", async ({ browser }) => {
  const other = await signedInOwner(browser, "Other");
  const { context, page, slug } = await signedInOwner(browser);
  try {
    const { rows } = await sql<{ id: string }>(`select id from "user" where email = lower($1)`, [
      other.email,
    ]);
    expect(rows).toHaveLength(1);
    for (const query of [
      "action=organization.deleted",
      "page=0",
      "page=abc",
      `actor=${rows[0]!.id}`,
      "actor=a'b",
    ]) {
      const response = await page.goto(`/o/${slug}/activity?${query}`);
      expect(response?.status(), query).toBe(200);
      await expect(
        page.getByRole("heading", { level: 2, name: "These filters can't be used" }),
      ).toBeVisible();
      await expect(table(page)).toHaveCount(0);
    }
    await page.getByRole("link", { name: "Show all activity" }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${slug}/activity$`));
    await expect(table(page).locator("tbody tr")).toHaveCount(2); // organisation created + MFA on
  } finally {
    await other.context.close();
    await context.close();
  }
});

// AC14: warden, accountant and maintenance get FORBIDDEN (403) and no Activity link.
for (const role of ["warden", "accountant", "maintenance"] as const) {
  test(`${role}: the activity page is forbidden and not in the navigation`, async ({ browser }) => {
    const { context, page, slug, email } = await signedInOwner(browser);
    try {
      const result = await sql(
        `update memberships set role = $2
          where user_id = (select id from "user" where email = lower($1))`,
        [email, role],
      );
      expect(result.rowCount).toBe(1);
      await page.setViewportSize({ width: 1280, height: 900 });
      const response = await page.goto(`/o/${slug}/activity`);
      expect(response?.status()).toBe(403);
      await expect(page.getByRole("heading", { level: 1, name: "Not available" })).toBeVisible();
      await expect(page.getByText("Organisation created")).toHaveCount(0);
      const sections = page.getByRole("navigation", { name: "Sections" });
      await expect(sections.getByRole("link", { name: "Overview" })).toBeVisible();
      await expect(sections.getByRole("link", { name: "Activity" })).toHaveCount(0);
      expect(await seriousViolations(page)).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

// AC14 (N13): no serious or critical axe violations in either theme at 320 and 1280 px, with
// entries, the error state and the empty state; nothing scrolls sideways.
test("axe: activity page, light and dark, 320 and 1280 px", async ({ browser }) => {
  const { context, page, slug } = await signedInOwner(browser);
  try {
    await addEntries(slug, 25);
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((value) => window.localStorage.setItem("theme", value), theme);
      for (const width of [320, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        for (const [state, query] of [
          ["entries", ""],
          ["error", "?page=0"],
          ["empty", "?action=mfa.disabled"],
        ] as const) {
          await page.goto(`/o/${slug}/activity${query}`);
          await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`));
          await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeVisible();
          expect(await seriousViolations(page), `${state} ${theme} ${width}`).toEqual([]);
          await noSidewaysScroll(page);
        }
        // An open "Changes" disclosure too.
        await page.goto(`/o/${slug}/activity?action=organization.created`);
        const changes = page.locator("details:visible summary", { hasText: "Changes" }).first();
        await changes.click();
        await expect(page.locator("details[open]:visible")).toContainText("After");
        expect(await seriousViolations(page), `changes ${theme} ${width}`).toEqual([]);
        await noSidewaysScroll(page);
      }
    }
  } finally {
    await context.close();
  }
});

// AC14 (N13): the filters and the page links work by keyboard, with a visible focus ring.
test("keyboard: filters and page links", async ({ browser }) => {
  const { context, page, slug } = await signedInOwner(browser);
  try {
    await addEntries(slug, 25);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/o/${slug}/activity`);
    const person = page.getByLabel("Person");
    const action = page.getByLabel("Action");
    const apply = page.getByRole("button", { name: "Apply filters" });

    await person.focus();
    await expect(person).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(action).toBeFocused();
    expect(await action.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
    await action.selectOption("invitation.created");
    await page.keyboard.press("Tab");
    await expect(apply).toBeFocused();
    expect(await apply.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/action=invitation\.created/);
    await expect(table(page).locator("tbody tr")).toHaveCount(20);

    const older = page.getByRole("link", { name: "Older entries" });
    await older.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/action=invitation\.created&page=2$/);
    await expect(table(page).locator("tbody tr")).toHaveCount(5);
  } finally {
    await context.close();
  }
});
