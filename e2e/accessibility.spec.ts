import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page, type Request } from "@playwright/test";
import { clientContext, signUpVerifiedOwner } from "./support/accounts";

/**
 * The accessibility pass of identity-and-access (ticket 12, AC21, N13): the sign-up, sign-in,
 * verify, forgot/reset, invitation, staff and account security pages pass axe (no serious or
 * critical violations) in light and dark at 320 and 1280 px without sideways scrolling; they
 * are operable by keyboard with a visible focus indicator; a failed submit shows the error next
 * to its field, keeps what was typed (except passwords) and moves focus to the first error; and
 * the submit button is disabled while the request runs, so a double click sends one request.
 *
 * The axe checks run with the pointer wherever the last click left it: the primary button's
 * hover shade is readable too (TD20, `--primary-hover`).
 */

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

async function invite(page: Page, slug: string, email: string, role: string) {
  await page.goto(`/o/${slug}/staff`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Role").selectOption({ label: role });
  await page.getByRole("button", { name: "Send invitation", exact: true }).click();
  await expect(page.getByText(`Invitation sent to ${email}.`).first()).toBeVisible();
}

/** An owner (signed up, verified, TOTP on) with a pending invitation for a new person. */
async function ownerWithInvitation(browser: Browser) {
  const context = await clientContext(browser);
  const page = await context.newPage();
  const owner = await signUpVerifiedOwner(page, "Access");
  const inviteeEmail = `invitee-${crypto.randomUUID().slice(0, 8)}@access.example`;
  await invite(page, owner.slug, inviteeEmail, "Warden");
  const invitePath = await invitationPath(page, inviteeEmail);
  return { context, page, owner, inviteeEmail, invitePath };
}

/** Requests the page sends while `act` runs, matching `match`. */
async function requestsDuring(
  page: Page,
  match: (request: Request) => boolean,
  act: () => Promise<void>,
): Promise<number> {
  let count = 0;
  const listener = (request: Request) => {
    if (match(request)) count += 1;
  };
  page.on("request", listener);
  try {
    await act();
  } finally {
    page.off("request", listener);
  }
  return count;
}

/** A server action call (Next.js posts it to the page with a `next-action` header). */
const isServerAction = (request: Request) =>
  request.method() === "POST" && request.headers()["next-action"] !== undefined;

const isAuthPost = (path: string) => (request: Request) =>
  request.method() === "POST" && new URL(request.url()).pathname === `/api/auth${path}`;

// AC21: every page of the feature, light and dark, 320 and 1280 px.
test("axe: the feature's pages in light and dark at 320 and 1280 px", async ({ browser }) => {
  test.setTimeout(180_000);
  const { context, page, owner, invitePath } = await ownerWithInvitation(browser);
  const signedOut = await (await clientContext(browser)).newPage();
  const pages: { view: Page; path: string; heading: string | RegExp }[] = [
    { view: signedOut, path: "/sign-up", heading: "Create your account" },
    { view: signedOut, path: "/sign-in", heading: "Sign in" },
    { view: signedOut, path: "/verify-email", heading: "Verify your email" },
    { view: signedOut, path: "/forgot-password", heading: "Reset your password" },
    { view: signedOut, path: "/reset-password", heading: "Choose a new password" },
    { view: signedOut, path: invitePath, heading: `Join ${owner.orgName}` },
    { view: page, path: `/o/${owner.slug}/staff`, heading: "Staff" },
    { view: page, path: "/account/security", heading: "Account security" },
  ];
  try {
    for (const theme of ["light", "dark"] as const) {
      for (const view of [page, signedOut]) {
        await view.goto("/sign-in");
        await view.evaluate((value) => window.localStorage.setItem("theme", value), theme);
      }
      for (const width of [320, 1280]) {
        for (const { view, path, heading } of pages) {
          await view.setViewportSize({ width, height: 900 });
          await view.goto(path);
          await expect(view.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`));
          await expect(view.getByRole("heading", { level: 1, name: heading })).toBeVisible();
          const where = `${path} ${theme} ${width}`;
          expect(await seriousViolations(view), where).toEqual([]);
          await noSidewaysScroll(view);
        }
      }
    }
  } finally {
    await context.close();
    await signedOut.context().close();
  }
});

// AC21: each signed-out form is reached and submitted by keyboard alone, and every stop on
// the way shows a focus indicator.
for (const { path, submit } of [
  { path: "/sign-up", submit: "Create account" },
  { path: "/sign-in", submit: "Sign in" },
  { path: "/verify-email", submit: "Verify email" },
  { path: "/forgot-password", submit: "Send a reset code" },
  { path: "/reset-password", submit: "Set new password" },
]) {
  test(`keyboard: ${path} is operable by Tab and Enter with visible focus`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const button = page.getByRole("button", { name: submit, exact: true });
    let reached = false;
    for (let stop = 0; stop < 25 && !reached; stop += 1) {
      await page.keyboard.press("Tab");
      const focus = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const style = getComputedStyle(el);
        const ring = getComputedStyle(el.closest("label") ?? el);
        return {
          visible: el.getClientRects().length > 0,
          indicator:
            style.outlineStyle !== "none" ||
            style.boxShadow !== "none" ||
            ring.outlineStyle !== "none",
          text: `${el.tagName} ${el.getAttribute("name") ?? el.textContent?.trim() ?? ""}`,
        };
      });
      if (!focus) continue;
      expect(focus.visible, focus.text).toBe(true);
      expect(focus.indicator, `focus indicator on ${focus.text}`).toBe(true);
      reached = await button.evaluate((el) => el === document.activeElement);
    }
    expect(reached, `${submit} reached by Tab`).toBe(true);
    // Enter on the button submits: an empty form answers with an error, never a reload.
    await page.keyboard.press("Enter");
    await expect(page.locator("form [role=alert], form [aria-invalid=true]").first()).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
  });
}

// AC21: sign-up's server action runs once per double click; the error sits by its field, the
// other values stay, the password is cleared and focus moves to it.
test("sign-up: one request per double click, inline error, values kept, focus on the error", async ({
  browser,
}) => {
  const page = await (await clientContext(browser)).newPage();
  try {
    const run = crypto.randomUUID().slice(0, 8);
    await page.goto("/sign-up");
    await page.getByLabel("Your name").fill("Nisha Patel");
    await page.getByLabel("Email").fill(`nisha-${run}@access.example`);
    await page.getByLabel("Password", { exact: true }).fill("Password123");
    await page.getByLabel("Hostel or PG name").fill(`Nisha Stay ${run}`);
    const sent = await requestsDuring(page, isServerAction, async () => {
      await page.getByRole("button", { name: "Create account" }).dblclick();
      await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute(
        "aria-invalid",
        "true",
      );
    });
    expect(sent).toBe(1);
    const password = page.getByLabel("Password", { exact: true });
    await expect(password).toBeFocused();
    await expect(password).toHaveValue("");
    await expect(page.getByText(/too common/)).toBeVisible();
    await expect(page.getByLabel("Your name")).toHaveValue("Nisha Patel");
    await expect(page.getByLabel("Email")).toHaveValue(`nisha-${run}@access.example`);
    await expect(page.getByLabel("Hostel or PG name")).toHaveValue(`Nisha Stay ${run}`);
  } finally {
    await page.context().close();
  }
});

// AC21: sign-in posts once per double click; the email stays, the password is cleared and
// focus moves to the message.
test("sign-in: one request per double click, email kept, focus on the message", async ({
  browser,
}) => {
  const page = await (await clientContext(browser)).newPage();
  try {
    const email = `nobody-${crypto.randomUUID().slice(0, 8)}@access.example`;
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("not the right password at all");
    const alert = page.locator("form").getByRole("alert");
    const sent = await requestsDuring(page, isAuthPost("/sign-in/email"), async () => {
      await page.getByRole("button", { name: "Sign in" }).dblclick();
      await expect(alert).toBeVisible();
    });
    expect(sent).toBe(1);
    await expect(alert).toBeFocused();
    await expect(page.getByLabel("Email")).toHaveValue(email);
    await expect(page.getByLabel("Password")).toHaveValue("");
  } finally {
    await page.context().close();
  }
});

// AC21: verify, forgot and reset mark the field in error and focus it; typed values stay.
test("verify, forgot and reset: the first error is marked, announced and focused", async ({
  browser,
}) => {
  const page = await (await clientContext(browser)).newPage();
  try {
    const email = `someone-${crypto.randomUUID().slice(0, 8)}@access.example`;

    await page.goto("/forgot-password");
    await page.getByRole("button", { name: "Send a reset code" }).click();
    await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Email")).toBeFocused();

    await page.goto("/verify-email");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Verification code").fill("12");
    await page.getByRole("button", { name: "Verify email" }).click();
    const code = page.getByLabel("Verification code");
    await expect(code).toHaveAttribute("aria-invalid", "true");
    await expect(code).toBeFocused();
    await expect(page.getByLabel("Email")).toHaveValue(email);

    await page.goto("/reset-password");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Reset code").fill("000000");
    await page.getByLabel("New password", { exact: true }).fill("a fine new passphrase");
    const sent = await requestsDuring(page, isAuthPost("/email-otp/reset-password"), async () => {
      await page.getByRole("button", { name: "Set new password" }).dblclick();
      await expect(page.getByLabel("Reset code")).toHaveAttribute("aria-invalid", "true");
    });
    expect(sent).toBe(1);
    await expect(page.getByLabel("Reset code")).toBeFocused();
    await expect(page.getByLabel("Email")).toHaveValue(email);
    await expect(page.getByLabel("New password", { exact: true })).toHaveValue("");
  } finally {
    await page.context().close();
  }
});

// AC21: the invitation form (staff page) and the acceptance form: errors by their fields,
// focus on the first, values kept, one request per double click.
test("staff invite and invitation acceptance: inline errors, focus, one request per double click", async ({
  browser,
}) => {
  const { context, page, owner, inviteeEmail, invitePath } = await ownerWithInvitation(browser);
  const invitee = await (await clientContext(browser)).newPage();
  try {
    // Nothing chosen: both fields are marked, focus on the first (Email).
    await page.goto(`/o/${owner.slug}/staff`);
    await page.getByRole("button", { name: "Send invitation", exact: true }).click();
    await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Email")).toBeFocused();

    // The role stays chosen after an email error.
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByLabel("Role").selectOption({ label: "Accountant" });
    await page.getByRole("button", { name: "Send invitation", exact: true }).click();
    await expect(page.getByLabel("Email")).toBeFocused();
    await expect(page.getByLabel("Email")).toHaveValue("not-an-email");
    await expect(page.getByLabel("Role")).toHaveValue("accountant");

    // A double click sends one invitation.
    const email = `double-${crypto.randomUUID().slice(0, 8)}@access.example`;
    await page.getByLabel("Email").fill(email);
    const sent = await requestsDuring(page, isServerAction, async () => {
      await page.getByRole("button", { name: "Send invitation", exact: true }).dblclick();
      await expect(page.getByText(`Invitation sent to ${email}.`).first()).toBeVisible();
    });
    expect(sent).toBe(1);
    await page.goto(`/o/${owner.slug}/staff`);
    await expect(
      page
        .getByRole("region", { name: "Pending invitations" })
        .getByRole("cell", { name: email, exact: true }),
    ).toHaveCount(1);

    // Acceptance: a too-short password for a warden is refused once, by its field.
    await invitee.goto(invitePath);
    await expect(invitee.getByText(inviteeEmail)).toBeVisible();
    await invitee.getByLabel("Your name").fill("Kiran Das");
    await invitee.getByLabel("Password", { exact: true }).fill("short one");
    const accepts = await requestsDuring(invitee, isServerAction, async () => {
      await invitee.getByRole("button", { name: "Create account and join" }).dblclick();
      await expect(invitee.getByLabel("Password", { exact: true })).toHaveAttribute(
        "aria-invalid",
        "true",
      );
    });
    expect(accepts).toBe(1);
    await expect(invitee.getByLabel("Password", { exact: true })).toBeFocused();
    await expect(invitee.getByLabel("Password", { exact: true })).toHaveValue("");
    await expect(invitee.getByLabel("Your name")).toHaveValue("Kiran Das");
  } finally {
    await context.close();
    await invitee.context().close();
  }
});

// TD22: the sign-in page can carry an invitation link in `next`: no referrer, not indexed.
test("sign-in sends no referrer and is not indexed", async ({ page }) => {
  await page.goto("/sign-in?next=%2Finvite%2Fsomething");
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
});
