import { Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../logger";
import { createMailDelivery } from "./index";
import type { MailMessage, Mailer } from "./message";
import { resetCodeMail, staffInvitationMail, verificationCodeMail } from "./templates";

function logCapture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(...chunk.toString().split("\n").filter(Boolean));
      done();
    },
  });
  return { lines, logger: createLogger({ level: "trace", destination: stream }) };
}

function fakeMailer(fail?: Error): Mailer & { sent: MailMessage[] } {
  const sent: MailMessage[] = [];
  return {
    sent,
    send: vi.fn(async (message: MailMessage) => {
      if (fail) throw fail;
      sent.push(message);
    }),
  };
}

const ADDRESS = "warden.one@sunrise.example";
const CODE = "735102";
const TOKEN = "inv_tok_9f8e7d6c5b4a";

describe("mail delivery", () => {
  // AC17
  it("sends through the configured backend and reports success", async () => {
    const backend = fakeMailer();
    const capture = fakeMailer();
    const { logger } = logCapture();
    const deliver = createMailDelivery({ backend, capture, log: () => logger });

    expect(
      await deliver({ ...verificationCodeMail({ code: CODE, validMinutes: 10 }), to: ADDRESS }),
    ).toBe(true);
    expect(backend.sent).toHaveLength(1);
    expect(capture.sent).toHaveLength(0);
  });

  // AC17: demo-organisation mail is captured, never handed to SES.
  it("captures a demo-organisation message and never calls the backend", async () => {
    const backend = fakeMailer();
    const capture = fakeMailer();
    const { logger } = logCapture();
    const deliver = createMailDelivery({ backend, capture, log: () => logger });
    const invitation = staffInvitationMail({
      organizationName: "Demo Hostels",
      role: "warden",
      link: `https://app.example/invite/${TOKEN}`,
      validDays: 7,
    });

    expect(await deliver({ ...invitation, to: ADDRESS, orgId: "o-1", demo: true })).toBe(true);
    expect(backend.send).not.toHaveBeenCalled();
    expect(capture.sent).toEqual([{ ...invitation, to: ADDRESS, orgId: "o-1", demo: true }]);
  });

  // AC17: a failed send does not throw; it logs mail.send_failed with no address, code or token.
  it("logs mail.send_failed without address, code or token, and returns false", async () => {
    const leaky = new Error(`Rejected ${ADDRESS}: body had ${CODE} and ${TOKEN}`);
    leaky.name = "MessageRejected";
    const backend = fakeMailer(leaky);
    const { lines, logger } = logCapture();
    const deliver = createMailDelivery({ backend, capture: fakeMailer(), log: () => logger });

    for (const content of [
      verificationCodeMail({ code: CODE, validMinutes: 10 }),
      resetCodeMail({ code: CODE, validMinutes: 10 }),
      staffInvitationMail({
        organizationName: "Sunrise PG",
        role: "warden",
        link: `https://app.example/invite/${TOKEN}`,
        validDays: 7,
      }),
    ]) {
      expect(await deliver({ ...content, to: ADDRESS, orgId: "org-1" })).toBe(false);
    }

    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(JSON.parse(line)).toMatchObject({
        level: "error",
        reason: "mail.send_failed",
        orgId: "org-1",
        errorName: "MessageRejected",
      });
      expect(line).not.toContain(ADDRESS);
      expect(line).not.toContain(CODE);
      expect(line).not.toContain(TOKEN);
    }
    expect(lines.map((line) => (JSON.parse(line) as { kind: string }).kind)).toEqual([
      "verification_code",
      "reset_code",
      "staff_invitation",
    ]);
  });

  // AC17: a successful send logs nothing that could carry the message.
  it("writes no log line on success", async () => {
    const { lines, logger } = logCapture();
    const deliver = createMailDelivery({
      backend: fakeMailer(),
      capture: fakeMailer(),
      log: () => logger,
    });
    await deliver({ ...resetCodeMail({ code: CODE, validMinutes: 10 }), to: ADDRESS });
    expect(lines).toEqual([]);
  });
});
