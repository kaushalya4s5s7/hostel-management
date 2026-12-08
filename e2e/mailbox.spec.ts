import { spawn, type ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { Client } from "pg";
import {
  resetCodeMail,
  staffInvitationMail,
  verificationCodeMail,
} from "../src/server/mail/templates";
import { appDatabaseUrl } from "../tests/support/database";

/** Captures mail the way the capture backend does: one row per message in captured_mail. */
async function capture(to: string, messages: ReturnType<typeof resetCodeMail>[]): Promise<void> {
  const client = new Client({ connectionString: appDatabaseUrl() });
  await client.connect();
  try {
    for (const message of messages) {
      await client.query(
        `insert into captured_mail (recipient, subject, kind, text_body, html_body)
         values ($1, $2, $3, $4, $5)`,
        [to, message.subject, message.kind, message.text, message.html ?? null],
      );
    }
  } finally {
    await client.end();
  }
}

// AC17: the test server runs with APP_ENV=test, so captured mail is readable over HTTP.
test("/dev/mailbox shows captured verification, reset and invitation mail, newest first", async ({
  page,
}) => {
  const run = crypto.randomUUID().slice(0, 8);
  const to = `mailbox-${run}@sunrise.example`;
  await capture(to, [
    verificationCodeMail({ code: "481516", validMinutes: 10 }),
    resetCodeMail({ code: "234200", validMinutes: 10 }),
    staffInvitationMail({
      organizationName: "Sunrise PG",
      role: "warden",
      link: `http://127.0.0.1/invite/${run}`,
      validDays: 7,
    }),
  ]);

  const response = await page.goto("/dev/mailbox");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Dev mailbox" })).toBeVisible();

  const mine = page.getByRole("article").filter({ hasText: to });
  await expect(mine).toHaveCount(3);
  await expect(mine.nth(0)).toContainText(`http://127.0.0.1/invite/${run}`);
  await expect(mine.nth(1)).toContainText("234200");
  await expect(mine.nth(2)).toContainText("481516");
  await expect(mine.nth(2).locator("time")).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T/);
});

// AC17: a second server from the same build, configured as production, answers 404. It never
// touches the database (the mailbox is refused before any query), so the URL only has to pass
// the production configuration rules.
test.describe("with APP_ENV=production", () => {
  const port = Number(process.env.E2E_PORT ?? 3100) + 1;
  const base = `http://127.0.0.1:${port}`;
  let server: ChildProcess | undefined;

  test.beforeAll(async () => {
    server = spawn("node_modules/.bin/next", ["start", "--port", String(port), "-H", "127.0.0.1"], {
      env: {
        ...process.env,
        APP_ENV: "production",
        DATABASE_URL: `${appDatabaseUrl()}?sslmode=verify-full`,
        MAIL_BACKEND: "ses",
        MAIL_FROM: "no-reply@hostel.example",
        // Everything else production insists on (env.ts): storage, the scheduler's secret and
        // the payment webhook's. Never used: the mailbox is refused before any of them.
        STORAGE_BACKEND: "s3",
        S3_BUCKET: "playwright-only-bucket",
        JOB_RUNNER_SECRET: "playwright-only-job-runner-secret-0123456789abcdef",
        PAYMENT_WEBHOOK_SECRET: "playwright-only-webhook-secret-0123456789abcdef",
        DEMO_MODE: "false",
        // Production outside the demo refuses the simulated provider (review-round-1 AC1).
        PAYMENT_PROVIDER: "razorpay",
        RAZORPAY_KEY_ID: "rzp_test_playwrightonly",
        RAZORPAY_KEY_SECRET: "playwright-only-razorpay-secret",
        BETTER_AUTH_SECRET: "playwright-only-better-auth-secret-not-a-secret",
        BETTER_AUTH_URL: base,
        LOG_LEVEL: "warn",
      },
      stdio: "ignore",
    });
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        if ((await fetch(`${base}/api/health`)).ok) return;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) throw new Error("production server did not start");
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  });

  test.afterAll(() => {
    server?.kill();
  });

  test("/dev/mailbox returns 404", async ({ request }) => {
    const response = await request.get(`${base}/dev/mailbox`);
    expect(response.status()).toBe(404);
    const html = await response.text();
    expect(html).toContain("Page not found");
    // Nothing on the production 404 names the mailbox: not the content, not the title (R15).
    expect(html).toContain("<title>Page not found | Jostel</title>");
    expect(html).not.toContain("Dev mailbox");
    expect(html).not.toContain("Mail captured instead of sent");
  });
});
