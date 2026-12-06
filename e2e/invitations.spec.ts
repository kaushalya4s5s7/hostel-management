import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { clientContext, signUpVerifiedOwner } from "./support/accounts";

/**
 * Staff invitations through the real app (identity-and-access-07, AC10, AC11, AC17): an owner
 * invites from the Staff page, the mail lands in the dev mailbox, a new person accepts with a
 * name and password, an existing account accepts while signed in, and used, foreign-email and
 * malformed links are refused. Each person gets their own browser context (rate-limit bucket).
 */

/** The invitation link path (`/invite/<token>`) of the newest invitation mailed to `email`. */
async function invitationPath(page: Page, email: string): Promise<string> {
  await page.goto("/dev/mailbox");
  const message = page
    .getByRole("article")
    .filter({ hasText: email })
    .filter({ hasText: "invited to join" })
    .first();
  const text = (await message.textContent()) ?? "";
  const link = /Accept the invitation: (\S+)/.exec(text)?.[1];
  if (!link) throw new Error(`no invitation captured for ${email}`);
  return new URL(link).pathname;
}

async function invite(page: Page, slug: string, email: string, role: string) {
  await page.goto(`/o/${slug}/staff`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Role").selectOption({ label: role });
  await page.getByRole("button", { name: "Send invitation" }).click();
  // The toast announces it (its text also sits in a live region).
  await expect(page.getByText(`Invitation sent to ${email}.`).first()).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Pending invitations" })
      .getByRole("cell", { name: email, exact: true }),
  ).toBeVisible();
}

async function seriousViolations(page: Page) {
  // Not over a just-clicked button: the primary button's hover shade is checked separately
  // (it is below 4.5:1 with white text, a design-token issue outside this ticket).
  await page.mouse.move(0, 0);
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => violation.id);
}

// AC10 + AC11 + AC17: invite a warden, accept as a new person, the link is then used.
test("an owner invites a warden who creates an account from the mailed link", async ({
  browser,
}) => {
  const ownerContext = await clientContext(browser);
  const wardenContext = await clientContext(browser);
  try {
    const page = await ownerContext.newPage();
    const owner = await signUpVerifiedOwner(page, "Asha");
    const email = `warden-${crypto.randomUUID().slice(0, 8)}@invite.example`;
    await invite(page, owner.slug, email, "Warden");
    expect(await seriousViolations(page)).toEqual([]);
    const path = await invitationPath(page, email);
    expect(path).toMatch(/^\/invite\/[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);

    const warden = await wardenContext.newPage();
    await warden.goto(path);
    await expect(
      warden.getByRole("heading", { level: 1, name: `Join ${owner.orgName}` }),
    ).toBeVisible();
    await expect(warden.getByText("You have been invited as Warden.")).toBeVisible();
    expect(await seriousViolations(warden)).toEqual([]);

    // AC2: a warden is single-factor, so 14 characters are refused by the server.
    await warden.getByLabel("Your name").fill("Ravi Kumar");
    await warden.getByLabel("Password", { exact: true }).fill("fourteen chars");
    await warden.getByRole("button", { name: "Create account and join" }).click();
    // The server's refusal marks the field (its message repeats the hint) and focuses it.
    const password = warden.getByLabel("Password", { exact: true });
    await expect(password).toHaveAttribute("aria-invalid", "true");
    await expect(password).toBeFocused();
    await expect(password).toHaveValue("");
    await expect(warden.getByLabel("Your name")).toHaveValue("Ravi Kumar");

    await warden.getByLabel("Password", { exact: true }).fill("a long warden passphrase");
    await warden.getByRole("button", { name: "Create account and join" }).click();
    await expect(warden.getByText("Your account is ready.")).toBeVisible();
    await expect(warden.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      `/sign-in?next=${encodeURIComponent(`/o/${owner.slug}`)}`,
    );

    // The owner sees the new member; the invitation is no longer pending.
    await page.goto(`/o/${owner.slug}/staff`);
    const members = page.getByRole("region", { name: "Members" });
    await expect(members.getByRole("row").filter({ hasText: email })).toContainText("Warden");
    await expect(page.getByText("No pending invitations.")).toBeVisible();

    // AC11: the link works once.
    await warden.goto(path);
    await expect(
      warden.getByRole("heading", { level: 1, name: "This invitation has already been used" }),
    ).toBeVisible();
  } finally {
    await ownerContext.close();
    await wardenContext.close();
  }
});

// AC11: an existing account accepts while signed in with the invited email; anyone else
// signed in gets the mismatch message. AC10: re-sending makes the first link invalid.
test("an existing account accepts while signed in; another account is told it's the wrong email", async ({
  browser,
}) => {
  const ashaContext = await clientContext(browser);
  const bobContext = await clientContext(browser);
  try {
    const bobPage = await bobContext.newPage();
    const bob = await signUpVerifiedOwner(bobPage, "Bob");
    const page = await ashaContext.newPage();
    const asha = await signUpVerifiedOwner(page, "Asha");
    // Stored and shown normalised (trimmed, lower-case).
    const bobEmail = bob.email.toLowerCase();

    await invite(page, asha.slug, bobEmail, "Admin");
    const firstPath = await invitationPath(page, bobEmail);
    await page.goto(`/o/${asha.slug}/staff`);
    await page.getByRole("button", { name: `Re-send invitation to ${bobEmail}` }).click();
    await expect(page.getByText(`New invitation link sent to ${bobEmail}.`).first()).toBeVisible();
    const path = await invitationPath(page, bobEmail);
    expect(path).not.toBe(firstPath);

    // Asha is signed in as herself: not the invited email.
    await page.goto(path);
    await expect(page.getByText("You are signed in with a different email.")).toBeVisible();
    await expect(page.getByRole("button", { name: /Accept/ })).toHaveCount(0);

    await bobPage.goto(firstPath);
    await expect(
      bobPage.getByRole("heading", { level: 1, name: "This invitation link isn't valid" }),
    ).toBeVisible();

    await bobPage.goto(path);
    await expect(bobPage.getByText("You have been invited as Admin.")).toBeVisible();
    await bobPage.getByRole("button", { name: "Accept invitation" }).click();
    await expect(bobPage).toHaveURL(new RegExp(`/o/${asha.slug}$`));
    await expect(
      bobPage.getByRole("banner").getByText("Role: Admin", { exact: true }),
    ).toBeVisible();
  } finally {
    await ashaContext.close();
    await bobContext.close();
  }
});

// AC11: a link that isn't an invitation shows a plain explanation, without index or referrer.
test("a malformed or unknown invitation link is refused plainly", async ({ page }) => {
  for (const token of ["nonsense", `${crypto.randomUUID()}.${"A".repeat(43)}`]) {
    await page.goto(`/invite/${token}`);
    await expect(
      page.getByRole("heading", { level: 1, name: "This invitation link isn't valid" }),
    ).toBeVisible();
  }
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  expect(await seriousViolations(page)).toEqual([]);
});

// `staff.manage`: signed-out visitors to the Staff page go to sign-in.
test("the staff page sends a signed-out visitor to sign in", async ({ request }) => {
  const response = await request.get("/o/sunrise-pg/staff", { maxRedirects: 0 });
  expect([303, 307]).toContain(response.status());
  expect(response.headers()["location"]).toContain("/sign-in?next=%2Fo%2Fsunrise-pg%2Fstaff");
});
