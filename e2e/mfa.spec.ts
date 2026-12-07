import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { unusedTotpCode } from "../tests/support/totp";
import {
  clientContext,
  enrolTotp,
  enterTotp,
  OWNER_PASSWORD,
  verificationCode,
} from "./support/accounts";

/**
 * TOTP two-step sign-in through the real app (identity-and-access-06, AC6): an owner is held
 * at the set-up page until they enrol (QR code rendered on the server, CSP-clean), then every
 * sign-in asks for a TOTP or an unused backup code, and an owner can't turn it off.
 */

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
  // A step that just replaced the previous one may still be fading its button in from the
  // pending state; check the settled page, not a frame of a CSS transition.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => violation.id);
}

/** Signs an owner up and verifies the email, stopping where getCtx sends them: the set-up. */
async function signUpUnenrolledOwner(page: Page) {
  const run = crypto.randomUUID().slice(0, 8);
  const email = `mfa-${run}@context.example`;
  const orgName = `Mfa PG ${run}`;
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Meera");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(OWNER_PASSWORD);
  await page.getByLabel("Hostel or PG name").fill(orgName);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/verify-email$/);
  const code = await verificationCode(page, email);
  await page.goto("/verify-email");
  await page.getByLabel("Verification code").fill(code);
  await page.getByRole("button", { name: "Verify email" }).click();
  const slug = `mfa-pg-${run}`;
  return { email, orgName, slug };
}

async function signOut(page: Page) {
  await page.goto("/account/security");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in\?notice=signed-out$/);
}

async function passwordStep(page: Page, email: string) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(OWNER_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByLabel("Authentication code")).toBeVisible();
}

// AC6 (+ AC22's enrolment step): set-up is enforced, QR + key, a code confirms, backup codes
// once; afterwards sign-in takes a TOTP or an unused backup code, never a used one.
test("an owner sets up TOTP before anything else, then signs in with a code or a backup code", async ({
  browser,
}) => {
  const context = await clientContext(browser);
  try {
    const page = await context.newPage();
    const violations = await watchCsp(page);
    const { email, orgName, slug } = await signUpUnenrolledOwner(page);
    const setupUrl = `/account/security/setup?next=${encodeURIComponent(`/o/${slug}`)}`;
    await expect(page).toHaveURL(setupUrl);
    await expect(
      page.getByRole("heading", { level: 1, name: "Set up two-step sign-in" }),
    ).toBeVisible();

    // AC6: every /o/… page sends them back here until they enrol.
    await page.goto(`/o/${slug}?tab=1`);
    await expect(page).toHaveURL(
      `/account/security/setup?next=${encodeURIComponent(`/o/${slug}?tab=1`)}`,
    );
    await page.goto(setupUrl);

    // A wrong password doesn't start it.
    await page.getByLabel("Your password").fill("not my password at all");
    await page.getByRole("button", { name: "Start set-up" }).click();
    await expect(page.locator("form").getByRole("alert")).toHaveText("That password isn't right.");

    await page.getByLabel("Your password").fill(OWNER_PASSWORD);
    await page.getByRole("button", { name: "Start set-up" }).click();
    // The QR code is an inline SVG from the server; the manual key is beside it.
    const qr = page.getByRole("img", { name: /QR code/ });
    await expect(qr.locator("svg path").first()).toBeAttached();
    const key = ((await page.getByLabel("Set-up key").textContent()) ?? "").replace(/\s/g, "");
    expect(key).toMatch(/^[A-Z2-7]{16,}$/);
    expect(await seriousViolations(page)).toEqual([]);

    // A wrong code is refused; MFA isn't on yet.
    await page.getByLabel("6-digit code from the app").fill("000000");
    await page.getByRole("button", { name: "Turn on two-step sign-in" }).click();
    await expect(page.locator("form").getByRole("alert")).toContainText("didn't work");
    await page.getByLabel("6-digit code from the app").fill(await unusedTotpCode(key));
    await page.getByRole("button", { name: "Turn on two-step sign-in" }).click();
    await expect(page.getByRole("heading", { name: "Save your backup codes" })).toBeVisible();
    const backupCodes = (
      await page.getByRole("list", { name: "Backup codes" }).getByRole("listitem").allTextContents()
    ).map((code) => code.trim());
    expect(backupCodes).toHaveLength(10);
    await page.getByRole("button", { name: "I've saved my backup codes" }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${slug}$`));
    // The shell (ticket 05): Overview, with the organisation named in the header.
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    await expect(page.getByRole("banner")).toContainText(orgName);

    // The account page says it's on and that an owner can't turn it off.
    await page.goto("/account/security");
    await expect(page.getByText("can't be turned off")).toBeVisible();
    await expect(page.getByRole("button", { name: "Turn off two-step sign-in" })).toHaveCount(0);

    // AC6: the password alone isn't enough; an unused backup code is.
    await signOut(page);
    await passwordStep(page, email);
    expect(await seriousViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Use a backup code instead" }).click();
    await page.getByLabel("Backup code").fill(backupCodes[0]!);
    await page.getByRole("button", { name: "Verify and sign in" }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${slug}$`));

    // AC6: a used backup code fails; a TOTP from the app works.
    await signOut(page);
    await passwordStep(page, email);
    await page.getByRole("button", { name: "Use a backup code instead" }).click();
    await page.getByLabel("Backup code").fill(backupCodes[0]!);
    await page.getByRole("button", { name: "Verify and sign in" }).click();
    await expect(page.locator("form").getByRole("alert")).toHaveText(
      "That backup code isn't valid or has already been used.",
    );
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.getByRole("button", { name: "Use the authenticator app" }).click();
    await enterTotp(page, key);
    await expect(page).toHaveURL(new RegExp(`/o/${slug}$`));

    expect(await violations()).toEqual([]);
  } finally {
    await context.close();
  }
});

// AC21 baseline: the set-up page's first step passes axe; the helper then completes it.
test("axe: the set-up page has no serious or critical violations", async ({ browser }) => {
  const context = await clientContext(browser);
  try {
    const page = await context.newPage();
    await signUpUnenrolledOwner(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "Set up two-step sign-in" }),
    ).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
    const { totpKey } = await enrolTotp(page, OWNER_PASSWORD);
    expect(totpKey.length).toBeGreaterThan(15);
  } finally {
    await context.close();
  }
});
