import { expect, test, type Page } from "@playwright/test";
import { OWNER_PASSWORD, clientContext, enrolTotp, verificationCode } from "./support/accounts";

/**
 * The end-to-end journey of identity-and-access (ticket 12, AC22), through the real app only:
 * an owner signs up, verifies the email with the code from `/dev/mailbox`, enrols TOTP (the
 * test computes the code from the key the page shows), invites a warden; the warden accepts
 * from the mailed link, signs in and sees the warden's navigation; the owner revokes the
 * warden, whose next navigation lands on `/sign-in`. Each person has their own browser.
 */

const sections = (page: Page) => page.getByRole("navigation", { name: "Sections" });

async function sectionNames(page: Page): Promise<string[]> {
  return sections(page)
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.textContent?.trim() ?? ""));
}

/** The invitation link path (`/invite/<token>`) of the newest invitation mailed to `email`. */
async function invitationPath(page: Page, email: string): Promise<string> {
  await page.goto("/dev/mailbox");
  const message = page
    .getByRole("article")
    .filter({ hasText: email })
    .filter({ hasText: "invited to join" })
    .first();
  const link = /Accept the invitation: (\S+)/.exec((await message.textContent()) ?? "")?.[1];
  if (!link) throw new Error(`no invitation captured for ${email}`);
  return new URL(link).pathname;
}

test("owner signs up, enrols TOTP, invites a warden who joins; revoking signs the warden out", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const run = crypto.randomUUID().slice(0, 8);
  const ownerEmail = `journey-owner-${run}@journey.example`;
  const wardenEmail = `journey-warden-${run}@journey.example`;
  const orgName = `Journey PG ${run}`;
  const slug = `journey-pg-${run}`;
  const wardenPassword = "a long warden passphrase";

  const ownerContext = await clientContext(browser);
  const wardenContext = await clientContext(browser);
  try {
    const owner = await ownerContext.newPage();
    const warden = await wardenContext.newPage();
    await owner.setViewportSize({ width: 1280, height: 900 });
    await warden.setViewportSize({ width: 1280, height: 900 });

    // 1. The owner signs up.
    await owner.goto("/sign-up");
    await owner.getByLabel("Your name").fill("Journey Owner");
    await owner.getByLabel("Email").fill(ownerEmail);
    await owner.getByLabel("Password", { exact: true }).fill(OWNER_PASSWORD);
    await owner.getByLabel("Hostel or PG name").fill(orgName);
    await owner.getByRole("button", { name: "Create account" }).click();
    await expect(owner).toHaveURL(/\/verify-email$/);

    // 2. Verifies the email with the code from the dev mailbox.
    const code = await verificationCode(owner, ownerEmail);
    await owner.goto("/verify-email");
    await owner.getByLabel("Verification code").fill(code);
    await owner.getByRole("button", { name: "Verify email" }).click();

    // 3. An owner must enrol TOTP before reaching the organisation (AC6).
    await expect(owner).toHaveURL(
      `/account/security/setup?next=${encodeURIComponent(`/o/${slug}`)}`,
    );
    await enrolTotp(owner, OWNER_PASSWORD);
    await expect(owner).toHaveURL(new RegExp(`/o/${slug}$`));
    // Every section an owner has, once each Phase 1 feature has added its own.
    expect(await sectionNames(owner)).toEqual([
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
    ]);

    // 4. Invites a warden from the Staff page.
    await sections(owner).getByRole("link", { name: "Staff" }).click();
    await expect(owner.getByRole("heading", { level: 1, name: "Staff" })).toBeVisible();
    await owner.getByLabel("Email").fill(wardenEmail);
    await owner.getByLabel("Role").selectOption({ label: "Warden" });
    await owner.getByRole("button", { name: "Send invitation" }).click();
    await expect(owner.getByText(`Invitation sent to ${wardenEmail}.`).first()).toBeVisible();

    // 5. The warden opens the mailed link and creates an account.
    await warden.goto(await invitationPath(warden, wardenEmail));
    await expect(warden.getByRole("heading", { level: 1, name: `Join ${orgName}` })).toBeVisible();
    await expect(warden.getByText("You have been invited as Warden.")).toBeVisible();
    await warden.getByLabel("Your name").fill("Journey Warden");
    await warden.getByLabel("Password", { exact: true }).fill(wardenPassword);
    await warden.getByRole("button", { name: "Create account and join" }).click();
    await expect(warden.getByText("Your account is ready.")).toBeVisible();

    // 6. Signs in and sees the warden's navigation: no Staff, no Activity (AC16).
    await warden.getByRole("link", { name: "Sign in" }).click();
    await expect(warden).toHaveURL(/\/sign-in\?next=/);
    await warden.getByLabel("Email").fill(wardenEmail);
    await warden.getByLabel("Password").fill(wardenPassword);
    await warden.getByRole("button", { name: "Sign in" }).click();
    await expect(warden).toHaveURL(new RegExp(`/o/${slug}$`));
    await expect(warden.getByRole("banner").getByText("Role: Warden")).toBeVisible();
    expect(await sectionNames(warden)).toEqual([
      "Overview",
      "Properties",
      "Residents",
      "Maintenance",
      "Announcements",
      "Inbox",
      "Reports",
      "Checkout",
      "Account security",
    ]);

    // 7. The owner revokes the warden, with a reason.
    await owner.goto(`/o/${slug}/staff`);
    const row = owner
      .getByRole("region", { name: "Members" })
      .getByRole("row")
      .filter({ hasText: wardenEmail });
    await expect(row).toContainText("Warden");
    await row.getByRole("button", { name: "Revoke Journey Warden" }).click();
    const dialog = owner.getByRole("dialog", { name: "Revoke Journey Warden?" });
    await dialog.getByLabel("Reason").fill("Journey complete");
    await dialog.getByRole("button", { name: "Revoke access" }).click();
    await expect(dialog).toBeHidden();
    await expect(row.getByText("Revoked")).toBeVisible();

    // 8. The warden's next navigation lands on sign-in.
    await warden.goto(`/o/${slug}`);
    await expect(warden).toHaveURL(/\/sign-in(\?|$)/);
    await expect(warden.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  } finally {
    await ownerContext.close();
    await wardenContext.close();
  }
});
