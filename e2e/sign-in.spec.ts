import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { clientContext, enterTotp, signUpVerifiedOwner } from "./support/accounts";

const PASSWORD = "blue mango rides daily";

/** The newest password reset code captured for `email` (dev mailbox, AC17). */
async function resetCode(page: Page, email: string): Promise<string> {
  // The reset code is mailed after the response (no timing oracle), so it may land a moment
  // after the reset page shows: reload the mailbox until it is there.
  let code: string | undefined;
  await expect(async () => {
    await page.goto("/dev/mailbox");
    const message = page
      .getByRole("article")
      .filter({ hasText: email })
      .filter({ hasText: "password reset code" })
      .first();
    code = /Your code is ([0-9]{6})/.exec(
      (await message.textContent({ timeout: 1000 })) ?? "",
    )?.[1];
    expect(code, `no reset code captured for ${email}`).toBeDefined();
  }).toPass({ timeout: 10_000 });
  return code ?? "";
}

/** A page in a browser context of its own: own cookies, own rate-limit bucket. */
async function freshPage(browser: Browser): Promise<Page> {
  return (await clientContext(browser)).newPage();
}

async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** The sign-in form's own error (Next.js adds an empty route announcer with role alert). */
function formAlert(page: Page) {
  return page.locator("form").getByRole("alert");
}

async function seriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => violation.id);
}

// AC4 + AC7 + proxy: sign out; the app route sends a signed-out visit to sign-in with next;
// a wrong password and an unknown email get the same message; the right one (and the owner's
// TOTP, AC6) returns there.
test("sign out, then sign in again and land on the page asked for", async ({ browser }) => {
  const page = await freshPage(browser);
  const { email, totpKey } = await signUpVerifiedOwner(page, "Signin");

  await page.goto("/account/security");
  await expect(page.getByRole("heading", { level: 1, name: "Account security" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in\?notice=signed-out$/);
  const cookies = await page.context().cookies();
  expect(cookies.some((c) => c.name.endsWith("session_token"))).toBe(false);

  await page.goto("/account/security");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount%2Fsecurity$/);

  await signIn(page, email, "not the right password at all");
  await expect(formAlert(page)).toHaveText(/don't match an account/);
  await expect(page.getByLabel("Password")).toHaveValue("");
  await expect(page.getByLabel("Email")).toHaveValue(email);
  const wrongPassword = await formAlert(page).textContent();

  await signIn(page, `nobody-${crypto.randomUUID().slice(0, 8)}@sunrise.example`, PASSWORD);
  // The answer clears the password; wait for it, since the message text is unchanged.
  await expect(page.getByLabel("Password")).toHaveValue("");
  await expect(formAlert(page)).toHaveText(wrongPassword ?? "");

  await signIn(page, email, PASSWORD);
  await enterTotp(page, totpKey);
  await expect(page).toHaveURL(/\/account\/security$/);
  const session = (await page.context().cookies()).find((c) => c.name.endsWith("session_token"));
  expect(session).toMatchObject({ httpOnly: true, sameSite: "Lax" });
});

// AC8 (with ticket 04): an off-site next is ignored; the user lands as usual.
test("an off-site next value is not followed", async ({ browser }) => {
  const page = await freshPage(browser);
  const { email, slug, totpKey } = await signUpVerifiedOwner(page, "Nextcheck");
  await page.context().clearCookies();
  await page.goto("/sign-in?next=%2F%2Fevil.example%2Fsteal");
  await signIn(page, email, PASSWORD);
  await enterTotp(page, totpKey);
  await expect(page).toHaveURL(new RegExp(`/o/${slug}$`));
});

// Account security: sessions are listed; ending another device's session signs it out.
test("ending another session signs that device out", async ({ browser }) => {
  const page = await freshPage(browser);
  const { email, slug, totpKey } = await signUpVerifiedOwner(page, "Devices");
  const otherPage = await freshPage(browser);
  await otherPage.goto("/sign-in");
  await signIn(otherPage, email, PASSWORD);
  await enterTotp(otherPage, totpKey);
  await expect(otherPage).toHaveURL(new RegExp(`/o/${slug}$`));

  await page.goto("/account/security");
  const items = page.getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: "(this device)" })).toHaveCount(1);
  await items
    .filter({ hasNotText: "(this device)" })
    .getByRole("button", { name: /End session/ })
    .click();
  await expect(items).toHaveCount(1);

  await otherPage.goto("/account/security");
  await expect(otherPage).toHaveURL(/\/sign-in\?next=%2Faccount%2Fsecurity$/);
});

// AC5: reset by email code; the policy applies; the new password works afterwards.
test("a password reset by email code sets the new password", async ({ browser }) => {
  const page = await freshPage(browser);
  const { email, slug, totpKey } = await signUpVerifiedOwner(page, "Reset");
  await page.context().clearCookies();

  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send a reset code" }).click();
  await expect(page).toHaveURL(/\/reset-password$/);
  await expect(page.getByLabel("Email")).toHaveValue(email.toLowerCase());

  const code = await resetCode(page, email);
  await page.goto("/reset-password");
  await page.getByLabel("Reset code").fill(code);
  await page.getByLabel("New password", { exact: true }).fill("Password123");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByText(/too common/)).toBeVisible();
  await expect(page.getByLabel("New password", { exact: true })).toBeFocused();

  const newPassword = "violet kites over the harbour";
  await page.getByLabel("New password", { exact: true }).fill(newPassword);
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page).toHaveURL(/\/sign-in\?notice=reset$/);
  await signIn(page, email, newPassword);
  await enterTotp(page, totpKey);
  await expect(page).toHaveURL(new RegExp(`/o/${slug}$`));
});

// AC5: the reset request looks the same for an unknown email.
test("a reset request for an unknown email goes to the same next step", async ({ browser }) => {
  const page = await freshPage(browser);
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(`nobody-${crypto.randomUUID().slice(0, 8)}@sunrise.example`);
  await page.getByRole("button", { name: "Send a reset code" }).click();
  await expect(page).toHaveURL(/\/reset-password$/);
});

// AC21 baseline: the new pages have no serious or critical axe violations.
for (const path of ["/sign-in", "/forgot-password", "/reset-password"]) {
  test(`axe: ${path} has no serious or critical violations`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });
}

test("axe: /account/security has no serious or critical violations", async ({ browser }) => {
  const page = await freshPage(browser);
  await signUpVerifiedOwner(page, "Axe");
  await page.goto("/account/security");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});
