import { SendEmailCommand } from "@aws-sdk/client-sesv2";
import { describe, expect, it, vi } from "vitest";
import { createSesMailer, type SesClient } from "./ses";
import { verificationCodeMail } from "./templates";

function fakeClient() {
  const send = vi.fn(async () => ({ MessageId: "m-1" }));
  return { client: { send } as unknown as SesClient, send };
}

describe("SES mailer", () => {
  // AC17: the production backend calls SES SendEmail from MAIL_FROM.
  it("sends one SendEmail command from MAIL_FROM to the recipient with text and HTML", async () => {
    const { client, send } = fakeClient();
    const mailer = createSesMailer({ from: "no-reply@hostel.example", client });
    const content = verificationCodeMail({ code: "123456", validMinutes: 10 });

    await mailer.send({ ...content, to: "owner@sunrise.example" });

    expect(send).toHaveBeenCalledOnce();
    const command = (send.mock.calls[0] as unknown as [SendEmailCommand])[0];
    expect(command).toBeInstanceOf(SendEmailCommand);
    expect(command.input).toEqual({
      FromEmailAddress: "no-reply@hostel.example",
      Destination: { ToAddresses: ["owner@sunrise.example"] },
      Content: {
        Simple: {
          Subject: { Data: content.subject, Charset: "UTF-8" },
          Body: {
            Text: { Data: content.text, Charset: "UTF-8" },
            Html: { Data: content.html, Charset: "UTF-8" },
          },
        },
      },
    });
  });

  // AC17
  it("omits the HTML part when the message has none", async () => {
    const { client, send } = fakeClient();
    await createSesMailer({ from: "no-reply@hostel.example", client }).send({
      kind: "reset_code",
      subject: "s",
      text: "t",
      to: "a@b.example",
    });
    const command = (send.mock.calls[0] as unknown as [SendEmailCommand])[0];
    expect(command.input.Content?.Simple?.Body).toEqual({ Text: { Data: "t", Charset: "UTF-8" } });
  });

  // AC17: a rejected send surfaces to the caller, which logs and carries on.
  it("throws when SES rejects the message", async () => {
    const client = { send: vi.fn(async () => Promise.reject(new Error("Throttling"))) };
    const mailer = createSesMailer({ from: "no-reply@hostel.example", client: client as never });
    await expect(
      mailer.send({ kind: "reset_code", subject: "s", text: "t", to: "a@b.x" }),
    ).rejects.toThrow("Throttling");
  });
});
