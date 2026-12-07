import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { unusedTotpCode } from "../../tests/support/totp";

export const OWNER_PASSWORD = "blue mango rides daily";

/** The newest verification code captured for `email` (the dev mailbox, AC17). */
export async function verificationCode(page: Page, email: string): Promise<string> {
  await page.goto("/dev/mailbox");
  const message = page
    .getByRole("article")
    .filter({ hasText: email })
    .filter({ hasText: "verification code" })
    .first();
  const text = (await message.textContent()) ?? "";
  const code = /Your code is ([0-9]{6})/.exec(text)?.[1];
  if (!code) throw new Error(`no verification code captured for ${email}`);
  return code;
}

/**
 * Signs an owner up through the UI and verifies the email, which signs them in; an owner must
 * set up two-step sign-in before reaching the organisation (AC6), so this enrols TOTP too and
 * lands on the organisation. Returns the organisation's name and slug, the authenticator key
 * (to compute codes like the app would) and the backup codes.
 */
export async function signUpVerifiedOwner(
  page: Page,
  label: string,
): Promise<{
  email: string;
  orgName: string;
  slug: string;
  totpKey: string;
  backupCodes: string[];
}> {
  const run = crypto.randomUUID().slice(0, 8);
  const email = `${label}-${run}@context.example`;
  const orgName = `${label} PG ${run}`;
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill(label);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(OWNER_PASSWORD);
  await page.getByLabel("Hostel or PG name").fill(orgName);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/verify-email$/);
  const code = await verificationCode(page, email);
  await page.goto("/verify-email");
  await page.getByLabel("Verification code").fill(code);
  await page.getByRole("button", { name: "Verify email" }).click();
  const slug = `${label.toLowerCase()}-pg-${run}`;
  await expect(page).toHaveURL(`/account/security/setup?next=${encodeURIComponent(`/o/${slug}`)}`);
  const { totpKey, backupCodes } = await enrolTotp(page, OWNER_PASSWORD);
  await expect(page).toHaveURL(new RegExp(`/o/${slug}$`));
  return { email, orgName, slug, totpKey, backupCodes };
}

/**
 * Completes `/account/security/setup` like a person with an authenticator app: password, read
 * the manual key, enter the code computed from it, note the backup codes, continue.
 */
export async function enrolTotp(
  page: Page,
  password: string,
): Promise<{ totpKey: string; backupCodes: string[] }> {
  await page.getByLabel("Your password").fill(password);
  await page.getByRole("button", { name: "Start set-up" }).click();
  const key = page.getByLabel("Set-up key");
  await expect(key).toBeVisible();
  const totpKey = ((await key.textContent()) ?? "").replace(/\s/g, "");
  await page.getByLabel("6-digit code from the app").fill(await unusedTotpCode(totpKey));
  await page.getByRole("button", { name: "Turn on two-step sign-in" }).click();
  await expect(page.getByRole("heading", { name: "Save your backup codes" })).toBeVisible();
  const backupCodes = await page
    .getByRole("list", { name: "Backup codes" })
    .getByRole("listitem")
    .allTextContents();
  expect(backupCodes).toHaveLength(10);
  await page.getByRole("button", { name: "I've saved my backup codes" }).click();
  return { totpKey, backupCodes: backupCodes.map((code) => code.trim()) };
}

/** The sign-in's second step (AC6): a fresh code from the authenticator key. */
export async function enterTotp(page: Page, totpKey: string): Promise<void> {
  const field = page.getByLabel("Authentication code");
  await expect(field).toBeVisible();
  await field.fill(await unusedTotpCode(totpKey));
  await page.getByRole("button", { name: "Verify and sign in" }).click();
}

/**
 * A browser context that looks like its own client to the auth rate limits, so parallel tests
 * that each verify an email don't share one bucket of 3 attempts a minute. The proxy takes the
 * client address from the rightmost `X-Forwarded-For` entry (`TRUSTED_PROXY_HOPS` = 0); in
 * production the edge appends the real one after anything a client sends (R33), but e2e has no
 * proxy in front, so this single address is used. Addresses come from the benchmarking range
 * 198.18.0.0/15, never a real client.
 */
export async function clientContext(browser: Browser): Promise<BrowserContext> {
  const octet = () => Math.floor(Math.random() * 254) + 1;
  return browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": `198.${18 + (octet() % 2)}.${octet()}.${octet()}` },
  });
}
