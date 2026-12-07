import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/** The newest verification code captured for `email` (AC17 mailbox; ticket 01 note). */
async function codeFromMailbox(page: Page, email: string): Promise<string> {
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

async function seriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => violation.id);
}

async function fillSignUp(
  page: Page,
  input: { name: string; email: string; password: string; orgName: string },
) {
  await page.getByLabel("Your name").fill(input.name);
  await page.getByLabel("Email").fill(input.email);
  await page.getByLabel("Password", { exact: true }).fill(input.password);
  await page.getByLabel("Hostel or PG name").fill(input.orgName);
}

// AC1 + AC3 + AC17: an owner signs up, reads the code from the dev mailbox and verifies.
test("an owner signs up, verifies the email with the mailed code and gets a session", async ({
  page,
  context,
}) => {
  const run = crypto.randomUUID().slice(0, 8);
  const email = `owner-${run}@sunrise.example`;
  await page.goto("/sign-up");
  await expect(page.getByRole("heading", { level: 1, name: "Create your account" })).toBeVisible();
  // Passphrase hint and live length meter (ADR-004 UX).
  await expect(page.getByText(/at least 8 characters/)).toBeVisible();
  await fillSignUp(page, {
    name: "Asha Rao",
    email: `  ${email.toUpperCase()} `,
    password: "blue mango rides daily",
    orgName: `Sunrise PG ${run}`,
  });
  await expect(page.getByText("22 of 8+ characters")).toBeVisible();
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page).toHaveURL(/\/verify-email$/);
  // The email arrives through a cookie, not the URL.
  await expect(page.getByLabel("Email")).toHaveValue(email);

  const code = await codeFromMailbox(page, email);
  await page.goto("/verify-email");
  await page.getByLabel("Verification code").fill(code);
  await page.getByRole("button", { name: "Verify email" }).click();
  // Landing (identity-and-access-04) via the TOTP set-up an owner must do first (AC6).
  await expect(page).toHaveURL(
    `/account/security/setup?next=${encodeURIComponent(`/o/sunrise-pg-${run}`)}`,
  );

  const session = (await context.cookies()).find((c) => c.name.endsWith("session_token"));
  expect(session).toMatchObject({ httpOnly: true, sameSite: "Lax" });
});

// AC2 + AC21: the server's policy reaches the form inline; other values stay, password clears.
test("a common password is refused inline and the other fields keep their values", async ({
  page,
}) => {
  const run = crypto.randomUUID().slice(0, 8);
  await page.goto("/sign-up");
  await fillSignUp(page, {
    name: "Ravi Kumar",
    email: `ravi-${run}@sunrise.example`,
    password: "Password123",
    orgName: `Ravi Stay ${run}`,
  });
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText(/too common/)).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
  await expect(page.getByLabel("Your name")).toHaveValue("Ravi Kumar");
  await expect(page.getByLabel("Hostel or PG name")).toHaveValue(`Ravi Stay ${run}`);
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  await expect(page).toHaveURL(/\/sign-up$/);
});

// AC3: a wrong code is refused with a message, and no session is created.
test("a wrong verification code is refused", async ({ page, context }) => {
  const run = crypto.randomUUID().slice(0, 8);
  const email = `wrong-${run}@sunrise.example`;
  await page.goto("/sign-up");
  await fillSignUp(page, {
    name: "Meera Iyer",
    email,
    password: "purple elephants dance",
    orgName: `Meera PG ${run}`,
  });
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/verify-email$/);
  const code = await codeFromMailbox(page, email);
  await page.goto("/verify-email");
  await page.getByLabel("Verification code").fill(code === "000000" ? "111111" : "000000");
  await page.getByRole("button", { name: "Verify email" }).click();
  await expect(page.getByText("That code is not right.", { exact: false })).toBeVisible();
  expect((await context.cookies()).some((c) => c.name.endsWith("session_token"))).toBe(false);
});

// AC21 (baseline): the new pages have no serious or critical axe violations.
for (const path of ["/sign-up", "/verify-email"]) {
  test(`axe: ${path} has no serious or critical violations`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });
}
