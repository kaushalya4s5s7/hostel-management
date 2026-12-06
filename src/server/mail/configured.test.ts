import { SendEmailCommand } from "@aws-sdk/client-sesv2";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../env";
import { capturedMail } from "../db/schema";

// The SES client the configured mailer builds; a stand-in so no request leaves the test.
const sesSend = vi.hoisted(() => vi.fn(async () => ({ MessageId: "m-1" })));
vi.mock("@aws-sdk/client-sesv2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-sesv2")>();
  return {
    ...actual,
    SESv2Client: class {
      send = sesSend;
    },
  };
});

const config = vi.hoisted(() => ({ current: {} as Partial<Env> }));
vi.mock("../env", () => ({ env: () => config.current }));

/** A database stand-in that records inserts and the limit of a select. */
function fakeDatabase() {
  const inserts: { table: unknown; values: unknown }[] = [];
  const limits: number[] = [];
  const database = {
    insert: (table: unknown) => ({
      values: async (values: unknown) => {
        inserts.push({ table, values });
      },
    }),
    select: () => ({
      from: () => ({
        orderBy: () => ({
          limit: async (n: number) => {
            limits.push(n);
            return [];
          },
        }),
      }),
    }),
  };
  return { inserts, limits, database: () => database as never };
}

const dbStandIn = vi.hoisted(() => ({ current: undefined as undefined | (() => never) }));
vi.mock("../db/client", () => ({ db: () => dbStandIn.current?.() }));

const { capturedMailbox, createConfiguredMailer, mailboxAvailable } = await import("./index");
const { verificationCodeMail } = await import("./templates");

const message = {
  ...verificationCodeMail({ code: "482913", validMinutes: 10 }),
  to: "owner@sunrise.example",
};

describe("configured mailer (MAIL_BACKEND)", () => {
  beforeEach(() => sesSend.mockClear());

  // AC17: MAIL_BACKEND=ses sends through SES from MAIL_FROM and writes nothing to the database.
  it("ses: sends one SendEmail from MAIL_FROM", async () => {
    const { inserts, database } = fakeDatabase();
    const mailer = createConfiguredMailer(
      { MAIL_BACKEND: "ses", MAIL_FROM: "no-reply@hostel.example" },
      database,
    );
    await mailer.send(message);

    expect(sesSend).toHaveBeenCalledOnce();
    const command = (sesSend.mock.calls[0] as unknown as [SendEmailCommand])[0];
    expect(command).toBeInstanceOf(SendEmailCommand);
    expect(command.input.FromEmailAddress).toBe("no-reply@hostel.example");
    expect(command.input.Destination).toEqual({ ToAddresses: ["owner@sunrise.example"] });
    expect(inserts).toEqual([]);
  });

  // AC17: MAIL_BACKEND=capture keeps the message in captured_mail and never calls SES.
  it("capture: inserts the message into captured_mail", async () => {
    const { inserts, database } = fakeDatabase();
    const mailer = createConfiguredMailer({ MAIL_BACKEND: "capture" }, database);
    await mailer.send(message);

    expect(sesSend).not.toHaveBeenCalled();
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.table).toBe(capturedMail);
    expect(inserts[0]?.values).toMatchObject({
      recipient: "owner@sunrise.example",
      subject: message.subject,
      kind: "verification_code",
      textBody: message.text,
    });
  });
});

describe("/dev/mailbox availability", () => {
  // AC17
  it("is available outside production and unavailable when APP_ENV=production", () => {
    config.current = { APP_ENV: "development" };
    expect(mailboxAvailable()).toBe(true);
    config.current = { APP_ENV: "test" };
    expect(mailboxAvailable()).toBe(true);
    config.current = { APP_ENV: "production" };
    expect(mailboxAvailable()).toBe(false);
  });

  // AC17: production answers null before any query.
  it("capturedMailbox() returns null in production without touching the database", async () => {
    const { limits, database } = fakeDatabase();
    dbStandIn.current = database;
    config.current = { APP_ENV: "production", MAX_PAGE_SIZE: 100 };
    expect(await capturedMailbox()).toBeNull();
    expect(limits).toEqual([]);
  });

  // AC17: the mailbox shows at most MAX_PAGE_SIZE messages.
  it("capturedMailbox() lists at most MAX_PAGE_SIZE messages", async () => {
    const { limits, database } = fakeDatabase();
    dbStandIn.current = database;
    config.current = { APP_ENV: "test", MAX_PAGE_SIZE: 37 };
    expect(await capturedMailbox()).toEqual([]);
    expect(limits).toEqual([37]);
  });
});
