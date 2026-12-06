import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { Client } from "pg";
import { adminDatabaseUrl } from "../tests/support/database";
import { clientContext, signUpVerifiedOwner } from "./support/accounts";

/**
 * Member management through the real app (identity-and-access-08): change a member's role and
 * revoke a member from the Staff page's confirmation dialogs (AC12), the revoked member's next
 * request is signed out, also when the old cookie is replayed (ADR-021); the header role
 * switcher for a user with several roles (AC13); axe and keyboard on the dialogs and switcher
 * (AC21). People sign up as owners of their own organisation; a membership in another
 * organisation is added in SQL as the test database's administrator (the app runs as app_rw).
 */

type Role = "owner" | "admin" | "warden" | "accountant" | "maintenance";

async function sql(text: string, values: unknown[]): Promise<number> {
  const client = new Client({ connectionString: adminDatabaseUrl() });
  await client.connect();
  try {
    return (await client.query(text, values)).rowCount ?? 0;
  } finally {
    await client.end();
  }
}

/** Gives the user with `email` a `role` membership in the organisation `slug`. */
async function addMembership(email: string, slug: string, role: Role): Promise<void> {
  const added = await sql(
    `insert into memberships (org_id, user_id, role, all_properties)
     select o.id, u.id, $3, true from organizations o, "user" u
      where o.slug = $2 and u.email = lower($1)`,
    [email, slug, role],
  );
  expect(added).toBe(1);
}

async function person(
  browser: Browser,
  label: string,
): Promise<{ context: BrowserContext; page: Page; email: string; slug: string; name: string }> {
  const context = await clientContext(browser);
  const page = await context.newPage();
  const account = await signUpVerifiedOwner(page, label);
  return { context, page, email: account.email, slug: account.slug, name: label };
}

async function seriousViolations(page: Page) {
  await page.mouse.move(0, 0);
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

/** The session cookie the browser holds now (to replay it after it was ended). */
async function sessionCookie(context: BrowserContext): Promise<string> {
  const cookie = (await context.cookies()).find((c) =>
    /^(__Secure-)?better-auth\.session_token$/.test(c.name),
  );
  if (!cookie) throw new Error("no session cookie");
  return `${cookie.name}=${cookie.value}`;
}

const membersTable = (page: Page) => page.getByRole("region", { name: "Members" });

// AC12 + AC22 (part): revoke with a required reason in a dialog; the member is signed out on
// their very next navigation, and the old cookie no longer works.
test("an owner revokes a warden, whose next request is signed out", async ({ browser }) => {
  const owner = await person(browser, "Owner");
  const warden = await person(browser, "Warden");
  try {
    await addMembership(warden.email, owner.slug, "warden");
    await warden.page.goto(`/o/${owner.slug}`);
    await expect(warden.page.getByRole("banner").getByText("Role: Warden")).toBeVisible();
    const oldCookie = await sessionCookie(warden.context);

    const page = owner.page;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/o/${owner.slug}/staff`);
    const row = membersTable(page).getByRole("row").filter({ hasText: warden.email });
    await row.getByRole("button", { name: "Revoke Warden" }).click();
    const dialog = page.getByRole("dialog", { name: "Revoke Warden?" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Reason")).toBeFocused();

    // The reason is required; the error is announced next to the field and focus stays there.
    await dialog.getByRole("button", { name: "Revoke access" }).click();
    await expect(dialog.getByText("Give a reason.")).toBeVisible();
    await expect(dialog.getByLabel("Reason")).toHaveAttribute("aria-invalid", "true");
    expect(await seriousViolations(page)).toEqual([]);

    await dialog.getByLabel("Reason").fill("Left the job");
    await dialog.getByRole("button", { name: "Revoke access" }).click();
    await expect(dialog).toBeHidden();
    await expect(row.getByText("Revoked")).toBeVisible();
    await expect(row.getByRole("button", { name: "Revoke Warden" })).toHaveCount(0);

    // The warden's next navigation lands on sign-in.
    await warden.page.goto(`/o/${owner.slug}`);
    await expect(warden.page).toHaveURL(/\/sign-in\?next=/);
    // Replaying the old cookie: still signed out, also in their own organisation.
    for (const path of [`/o/${owner.slug}`, `/o/${warden.slug}`]) {
      const replay = await owner.context.request.get(path, {
        headers: { cookie: oldCookie },
        maxRedirects: 0,
      });
      expect([303, 307]).toContain(replay.status());
      expect(replay.headers()["location"]).toContain("/sign-in?next=");
    }

    // The activity log shows the revocation with its reason.
    await page.goto(`/o/${owner.slug}/activity`);
    await expect(page.getByRole("cell", { name: "Member revoked" }).first()).toBeVisible();
  } finally {
    await owner.context.close();
    await warden.context.close();
  }
});

// AC12: change a member's role from a dialog, by keyboard; Cancel and Escape change nothing.
test("an owner changes a member's role from the Staff page", async ({ browser }) => {
  const owner = await person(browser, "Boss");
  const member = await person(browser, "Clerk");
  try {
    await addMembership(member.email, owner.slug, "accountant");
    const page = owner.page;
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(`/o/${owner.slug}/staff`);
    const row = membersTable(page).getByRole("row").filter({ hasText: member.email });
    const open = row.getByRole("button", { name: "Change role of Clerk" });

    await open.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Change role of Clerk" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("New role")).toBeFocused();
    // The current role isn't offered.
    await expect(dialog.getByRole("option", { name: "Accountant" })).toHaveCount(0);
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((value) => {
        window.localStorage.setItem("theme", value);
        document.documentElement.classList.remove("light", "dark");
        document.documentElement.classList.add(value);
      }, theme);
      expect(await seriousViolations(page), `dialog ${theme}`).toEqual([]);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
    await expect(row.getByRole("cell", { name: "Accountant", exact: true })).toBeVisible();

    await open.click();
    await dialog.getByLabel("New role").selectOption({ label: "Warden" });
    await dialog.getByRole("button", { name: "Change role" }).click();
    await expect(dialog).toBeHidden();
    await expect(row.getByRole("cell", { name: "Warden", exact: true })).toBeVisible();

    await member.page.goto(`/o/${owner.slug}`);
    await expect(member.page.getByRole("banner").getByText("Role: Warden")).toBeVisible();
  } finally {
    await owner.context.close();
    await member.context.close();
  }
});

// AC13 + spec Shells ("switcher if several"): the header role becomes a menu for a user with
// several roles here; keyboard switches the role, and navigation follows it.
test("a user with several roles switches the active role from the header", async ({ browser }) => {
  const user = await person(browser, "Multi");
  const single = await person(browser, "Single");
  try {
    await addMembership(user.email, user.slug, "accountant");
    const page = user.page;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/o/${user.slug}`);
    const sections = page.getByRole("navigation", { name: "Sections" });
    await expect(sections.getByRole("link", { name: "Staff" })).toBeVisible();

    const switcher = page.getByRole("button", { name: "Role: Owner, switch role" });
    await switcher.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitemradio", { name: "Owner" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(await seriousViolations(page), "switcher open").toEqual([]);
    await page.keyboard.press("Escape");
    await expect(switcher).toBeFocused();

    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitemradio", { name: "Accountant" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Role: Accountant, switch role" })).toBeVisible();
    await expect(sections.getByRole("link", { name: "Staff" })).toHaveCount(0);
    // The choice holds on the next requests of this session.
    const staff = await page.goto(`/o/${user.slug}/staff`);
    expect(staff?.status()).toBe(404);
    await page.goto(`/o/${user.slug}`);
    await expect(page.getByRole("button", { name: "Role: Accountant, switch role" })).toBeVisible();
    expect(await seriousViolations(page), "after switch").toEqual([]);

    // One role only: the plain role line, no switcher.
    await single.page.goto(`/o/${single.slug}`);
    await expect(single.page.getByRole("banner").getByText("Role: Owner")).toBeVisible();
    await expect(single.page.getByRole("button", { name: /switch role/ })).toHaveCount(0);
  } finally {
    await user.context.close();
    await single.context.close();
  }
});
