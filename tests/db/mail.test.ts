import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { createCaptureMailer, listCapturedMail } from "@/server/mail/capture";
import { createConfiguredMailer } from "@/server/mail";
import { resetCodeMail, staffInvitationMail, verificationCodeMail } from "@/server/mail/templates";
import { appDatabaseUrl } from "../support/database";
import { tablesMissingRls } from "../support/rls-catalogue";

const pool = new Pool({ connectionString: appDatabaseUrl(), max: 2 });
const database = drizzle({ client: pool, schema });
const mailer = createCaptureMailer(() => database);
const run = crypto.randomUUID().slice(0, 8);

beforeAll(async () => {
  // Other test files may capture mail too; this file only reads what it wrote.
  await database.execute(sql`select 1`);
});
afterAll(() => pool.end());

describe("captured mail (capture backend, as app_rw)", () => {
  // AC17: each message kind is captured with recipient, subject, kind and bodies.
  it("captures verification, reset and invitation messages, newest first", async () => {
    const to = `owner-${run}@sunrise.example`;
    const messages = [
      verificationCodeMail({ code: "111111", validMinutes: 10 }),
      resetCodeMail({ code: "222222", validMinutes: 10 }),
      staffInvitationMail({
        organizationName: "Sunrise PG",
        role: "warden",
        link: `https://app.example/invite/${run}`,
        validDays: 7,
      }),
    ];
    for (const content of messages) await mailer.send({ ...content, to });

    const mine = (await listCapturedMail(() => database, 100)).filter((m) => m.recipient === to);
    expect(mine.map((m) => m.kind)).toEqual([
      "staff_invitation",
      "reset_code",
      "verification_code",
    ]);
    const [invitation, reset, verification] = mine;
    expect(verification).toMatchObject({
      subject: messages[0]?.subject,
      textBody: messages[0]?.text,
      htmlBody: messages[0]?.html,
    });
    expect(reset?.textBody).toContain("222222");
    expect(invitation?.textBody).toContain(`https://app.example/invite/${run}`);
    expect(verification?.createdAt).toBeInstanceOf(Date);
  });

  // AC17
  it("lists at most the requested number of messages", async () => {
    for (let i = 0; i < 3; i++) {
      await mailer.send({
        ...resetCodeMail({ code: "333333", validMinutes: 10 }),
        to: `limit-${run}@x.example`,
      });
    }
    expect(await listCapturedMail(() => database, 2)).toHaveLength(2);
  });

  // AC17: MAIL_BACKEND=capture, as sendMail() builds it, writes a captured_mail row.
  it("the configured capture backend writes to captured_mail", async () => {
    const to = `configured-${run}@sunrise.example`;
    const configured = createConfiguredMailer({ MAIL_BACKEND: "capture" }, () => database);
    await configured.send({ ...resetCodeMail({ code: "444444", validMinutes: 10 }), to });

    const { rows } = await pool.query<{ kind: string; text_body: string }>(
      "select kind, text_body from captured_mail where recipient = $1",
      [to],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe("reset_code");
    expect(rows[0]?.text_body).toContain("444444");
  });

  // AC17: the mailbox is a global developer table, so it must not look like a tenant table.
  it("captured_mail has no org_id column and stays out of the tenant catalogue", async () => {
    const { rows } = await pool.query(
      `select column_name from information_schema.columns
        where table_name = 'captured_mail' and column_name = 'org_id'`,
    );
    expect(rows).toEqual([]);
    const client = await pool.connect();
    try {
      expect(await tablesMissingRls(client as never)).toEqual([]);
    } finally {
      client.release();
    }
  });
});
