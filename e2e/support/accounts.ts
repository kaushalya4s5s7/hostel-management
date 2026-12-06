import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";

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
 * Signs an owner up through the UI and verifies the email, which signs them in; returns the
 * organisation's name and slug.
 */
export async function signUpVerifiedOwner(
  page: Page,
  label: string,
): Promise<{ email: string; orgName: string; slug: string }> {
  const run = crypto.randomUUID().slice(0, 8);
  const email = `${label}-${run}@context.example`;
  const orgName = `${label} PG ${run}`;
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill(label);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("blue mango rides daily");
  await page.getByLabel("Hostel or PG name").fill(orgName);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/verify-email$/);
  const code = await verificationCode(page, email);
  await page.goto("/verify-email");
  await page.getByLabel("Verification code").fill(code);
  await page.getByRole("button", { name: "Verify email" }).click();
  const slug = `${label.toLowerCase()}-pg-${run}`;
  await expect(page).toHaveURL(new RegExp(`/o/${slug}$`));
  return { email, orgName, slug };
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
