import { Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../logger";
import { classifyMailError, createMailDeliverer } from "./index";
import type { MailMessage, Mailer } from "./message";
import { announcementMail } from "./templates";

const ADDRESS = "resident.one@sunrise.example";
const OTHER = "someone.else@sunrise.example";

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

function mailer(outcome: string | Error | undefined): Mailer {
  return {
    send: vi.fn(async () => {
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }),
  };
}

const message = (extra: Partial<MailMessage> = {}): MailMessage => ({
  ...announcementMail({
    organizationName: "Sunrise PG",
    title: "Water off",
    body: "Water is off 10 to 2.",
    link: "https://app.example/portal/inbox",
    urgent: false,
  }),
  to: ADDRESS,
  orgId: "org-1",
  ...extra,
});

describe("deliverMail (communications-02)", () => {
  // AC7: a send reports the provider's message id.
  it("returns the provider message id on success", async () => {
    const { logger } = logCapture();
    const deliver = createMailDeliverer({
      backend: mailer("0100018f-ses-id"),
      capture: mailer("captured"),
      log: () => logger,
    });
    expect(await deliver(message())).toEqual({ ok: true, providerMessageId: "0100018f-ses-id" });
  });

  // AC7: demo mail is captured and never reaches the backend.
  it("sends a demo message to the capture backend only", async () => {
    const backend = mailer("ses-id");
    const { logger } = logCapture();
    const deliver = createMailDeliverer({
      backend,
      capture: mailer("captured"),
      log: () => logger,
    });
    expect(await deliver(message({ demo: true }))).toEqual({
      ok: true,
      providerMessageId: "captured",
    });
    expect(backend.send).not.toHaveBeenCalled();
  });

  // AC8: failures become codes, never the provider's message, and the log has no address.
  it("maps a refusal to MAIL_REJECTED and anything else to MAIL_UNAVAILABLE, never throwing", async () => {
    const leaky = new Error(`Rejected ${ADDRESS}`);
    leaky.name = "MessageRejected";
    const down = new Error(`connect ECONNRESET for ${ADDRESS}`);
    const { lines, logger } = logCapture();
    const rejected = createMailDeliverer({
      backend: mailer(leaky),
      capture: mailer("c"),
      log: () => logger,
    });
    const unavailable = createMailDeliverer({
      backend: mailer(down),
      capture: mailer("c"),
      log: () => logger,
    });
    expect(await rejected(message())).toEqual({ ok: false, errorCode: "MAIL_REJECTED" });
    expect(await unavailable(message())).toEqual({ ok: false, errorCode: "MAIL_UNAVAILABLE" });
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(JSON.parse(line)).toMatchObject({
        reason: "mail.send_failed",
        kind: "announcement",
        orgId: "org-1",
      });
      expect(line).not.toContain(ADDRESS);
    }
  });

  // AC8
  it("reports NO_ADDRESS for an empty recipient without calling a backend", async () => {
    const backend = mailer("id");
    const { logger } = logCapture();
    const deliver = createMailDeliverer({ backend, capture: mailer("c"), log: () => logger });
    expect(await deliver(message({ to: "  " }))).toEqual({ ok: false, errorCode: "NO_ADDRESS" });
    expect(backend.send).not.toHaveBeenCalled();
  });

  // AC8
  it("classifies throttling and server errors as unavailable and other 4xx as rejected", () => {
    const named = (name: string, status?: number) =>
      Object.assign(new Error("x"), { name, $metadata: { httpStatusCode: status } });
    expect(classifyMailError(named("TooManyRequestsException", 429))).toBe("MAIL_UNAVAILABLE");
    expect(classifyMailError(named("ThrottlingException"))).toBe("MAIL_UNAVAILABLE");
    expect(classifyMailError(named("InternalFailure", 500))).toBe("MAIL_UNAVAILABLE");
    expect(classifyMailError(named("BadRequestException", 400))).toBe("MAIL_REJECTED");
    expect(classifyMailError(named("Other", 403))).toBe("MAIL_REJECTED");
    expect(classifyMailError("boom")).toBe("MAIL_UNAVAILABLE");
  });
});

describe("announcementMail (communications-02)", () => {
  // AC7: subject, body, inbox link.
  it("builds the subject, the text and an inbox link, for one recipient", () => {
    const content = announcementMail({
      organizationName: "Sunrise PG",
      title: "Water off",
      body: "Water is off 10 to 2.\nUse the tank.",
      link: "https://app.example/o/sunrise/inbox",
      urgent: false,
    });
    expect(content).toMatchObject({ kind: "announcement", subject: "Sunrise PG: Water off" });
    expect(content.text).toContain("Water is off 10 to 2.\nUse the tank.");
    expect(content.text).toContain("https://app.example/o/sunrise/inbox");
    expect(content.text).toContain("turn announcement emails off");
    expect(content.text).not.toContain(OTHER);
  });

  // AC9: urgent ones say why they can't be turned off, with a prefixed subject.
  it("prefixes an urgent subject and explains why it can't be turned off", () => {
    const content = announcementMail({
      organizationName: "Sunrise PG",
      title: "Gas leak",
      body: "Leave the block.",
      link: "https://app.example/portal/inbox",
      urgent: true,
    });
    expect(content).toMatchObject({
      kind: "announcement_urgent",
      subject: "Urgent: Sunrise PG: Gas leak",
    });
    expect(content.text).toContain("even if you turned announcement emails off");
    expect(content.text).not.toContain("preferences");
  });

  // AC7: nothing the publisher typed becomes markup.
  it("escapes the title and body in the HTML", () => {
    const content = announcementMail({
      organizationName: "A & B <PG>",
      title: `<script>alert("x")</script>`,
      body: `1 < 2 & "quotes" <img src=x onerror=alert(1)>`,
      link: "https://app.example/portal/inbox",
      urgent: false,
    });
    expect(content.html).not.toContain("<script>");
    expect(content.html).not.toContain("<img");
    expect(content.html).toContain("&lt;script&gt;");
    expect(content.html).toContain("A &amp; B &lt;PG&gt;");
    // The plain text keeps the author's characters as typed.
    expect(content.text).toContain("<img src=x onerror=alert(1)>");
  });
});
