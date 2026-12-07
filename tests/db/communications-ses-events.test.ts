import { createSign, generateKeyPairSync } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { publishAnnouncement } from "@/server/communications/announcements";
import { retryFailedEmails, deliverySummary } from "@/server/communications/deliveries";
import {
  handleMailEvents,
  stringToSign,
  type MailEventDeps,
  type SnsMessage,
} from "@/server/communications/ses-events";
import { retryReminderEmails } from "@/server/communications/reminder-log";
import { withTenant } from "@/server/db/tenant";
import { runJobs } from "@/server/jobs";
import { createSesMailer, type SesClient } from "@/server/mail/ses";
import { database, pool, setSubscription } from "../support/inventory";
import {
  addWardens,
  commsDeps,
  deliveriesOf,
  insertInvoice,
  key,
  label,
  sweepOnce,
} from "../support/communications";
import { addResident } from "../support/communications";
import { newSite, type Site } from "../support/maintenance";

/**
 * SES bounces and complaints through SNS (communications-part-2-05, AC13): the signature and
 * topic checks, the three-way match inside one tenant, and the SES tags.
 */
afterAll(() => pool.end());

const TOPIC = "arn:aws:sns:ap-south-1:123456789012:hostel-mail-events";
const CERT_URL = "https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-test.pem";
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = (k: typeof pair) => k.publicKey.export({ type: "spki", format: "pem" }).toString();

const deps = (extra: Partial<MailEventDeps> = {}): MailEventDeps => ({
  topicArn: TOPIC,
  fetchCert: async () => pem(pair),
  database,
  ...extra,
});

function signed(
  payload: Record<string, unknown>,
  extra: Partial<SnsMessage> = {},
  signer: typeof pair = pair,
  version: "1" | "2" = "1",
): SnsMessage {
  const message: SnsMessage = {
    Type: "Notification",
    MessageId: "m-1",
    TopicArn: TOPIC,
    Message: JSON.stringify(payload),
    Timestamp: "2027-03-01T10:00:00.000Z",
    SignatureVersion: version,
    Signature: "",
    SigningCertURL: CERT_URL,
    ...extra,
  };
  const sign = createSign(version === "1" ? "RSA-SHA1" : "RSA-SHA256");
  sign.update(stringToSign(message)!, "utf8");
  message.Signature = sign.sign(signer.privateKey, "base64");
  return message;
}

const post = (body: unknown, d: MailEventDeps = deps()) =>
  handleMailEvents(
    new Request("http://localhost/api/mail/events", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    d,
  );

const event = (type: string, org: string, delivery: string, messageId: string, extra = {}) => ({
  eventType: type,
  mail: { messageId, tags: { org: [org], delivery: [delivery] } },
  ...extra,
});

/** A `sent` delivery with a provider message id, in a fresh organisation. */
async function sentDelivery(name: string) {
  const site = await newSite(name);
  await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
  await addWardens(site.org, 1);
  const { announcementId } = await publishAnnouncement(
    site.org.ownerCtx,
    {
      propertyIds: [site.p1],
      roles: ["warden"],
      title: label("Bounce"),
      body: "Body",
      urgent: false,
      idempotencyKey: key(),
    },
    commsDeps,
  );
  const [delivery] = await deliveriesOf(site.org.orgId, announcementId);
  const messageId = `ses-${delivery!.id}`;
  await withTenant(
    site.org,
    (tx) =>
      tx.execute(sql`
        update email_deliveries set status = 'sent', attempts = 1, provider_message_id = ${messageId}
         where id = ${delivery!.id}::uuid`),
    database,
  );
  return { site, announcementId, deliveryId: delivery!.id, messageId };
}

const statusOf = async (site: Site, id: string) =>
  (await deliveriesOf(site.org.orgId)).find((d) => d.id === id)!;

describe("the route's gates (AC13)", () => {
  const bounce = { eventType: "Bounce", bounce: { bounceType: "Permanent" } };

  // AC13
  it("is 404 without a configured topic", async () => {
    const response = await post(signed(bounce), deps({ topicArn: undefined }));
    expect(response.status).toBe(404);
  });

  // AC13
  it("is 403 for a bad signature, a certificate off the SNS host and another topic; nothing changes", async () => {
    const d = await sentDelivery("ses1");
    const body = event("Bounce", d.site.org.orgId, d.deliveryId, d.messageId, {
      bounce: { bounceType: "Permanent" },
    });
    const forged = signed(body, {}, other);
    expect((await post(forged)).status).toBe(403);
    const tampered = { ...signed(body), Message: JSON.stringify({ ...body, extra: 1 }) };
    expect((await post(tampered)).status).toBe(403);
    const fetchCert = vi.fn(async () => pem(pair));
    for (const url of [
      "https://evil.example.com/cert.pem",
      "https://sns.ap-south-1.amazonaws.com.evil.example/cert.pem",
      "http://sns.ap-south-1.amazonaws.com/cert.pem",
      "https://sns.ap-south-1.amazonaws.com/cert.txt",
    ]) {
      const response = await post(signed(body, { SigningCertURL: url }), deps({ fetchCert }));
      expect(response.status).toBe(403);
    }
    expect(fetchCert).not.toHaveBeenCalled();
    const wrongTopic = signed(body, { TopicArn: "arn:aws:sns:ap-south-1:123456789012:other" });
    expect((await post(wrongTopic)).status).toBe(403);
    expect((await statusOf(d.site, d.deliveryId)).status).toBe("sent");
  });

  // AC13
  it("is 413 over 256 KB and 400 for anything that is not an SNS document", async () => {
    expect((await post("x".repeat(256 * 1024 + 1))).status).toBe(413);
    expect((await post("not json")).status).toBe(400);
    expect((await post({ hello: "world" })).status).toBe(400);
    expect((await post([1, 2])).status).toBe(400);
  });

  // AC13
  it("confirms a subscription only through an SNS host", async () => {
    const confirm = vi.fn(async () => {});
    const good = signed(
      {},
      {
        Type: "SubscriptionConfirmation",
        SubscribeURL: "https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription&Token=t",
        Token: "t",
        Message: "You have chosen to subscribe",
      },
    );
    expect((await post(good, deps({ confirm }))).status).toBe(200);
    expect(confirm).toHaveBeenCalledTimes(1);
    const bad = signed(
      {},
      {
        Type: "SubscriptionConfirmation",
        SubscribeURL: "https://evil.example.com/?Action=ConfirmSubscription",
        Token: "t",
        Message: "You have chosen to subscribe",
      },
    );
    expect((await post(bad, deps({ confirm }))).status).toBe(200);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe("bounces and complaints change a sent delivery (AC13)", () => {
  // AC13
  it("marks a permanent bounce and a complaint, with SignatureVersion 1 and 2", async () => {
    const a = await sentDelivery("ses2a");
    const bounce = event("Bounce", a.site.org.orgId, a.deliveryId, a.messageId, {
      bounce: { bounceType: "Permanent", diagnostic: "550 mailbox full for secret@example.com" },
    });
    expect((await post(signed(bounce, {}, pair, "1"))).status).toBe(200);
    expect(await statusOf(a.site, a.deliveryId)).toMatchObject({
      status: "bounced",
      error_code: "MAIL_BOUNCED",
    });
    const b = await sentDelivery("ses2b");
    const complaint = event("Complaint", b.site.org.orgId, b.deliveryId, b.messageId);
    expect((await post(signed(complaint, {}, pair, "2"))).status).toBe(200);
    expect(await statusOf(b.site, b.deliveryId)).toMatchObject({
      status: "bounced",
      error_code: "MAIL_COMPLAINT",
    });
    // The part 1 summary counts it as bounced.
    const summary = await deliverySummary(
      a.site.org.ownerCtx,
      { announcementId: a.announcementId },
      commsDeps,
    );
    expect(summary).toMatchObject({ bounced: 1, sent: 0 });
  });

  // AC13
  it("leaves a transient bounce, a delivery event and a duplicate alone, all with 200", async () => {
    const d = await sentDelivery("ses3");
    for (const body of [
      event("Bounce", d.site.org.orgId, d.deliveryId, d.messageId, {
        bounce: { bounceType: "Transient" },
      }),
      event("Delivery", d.site.org.orgId, d.deliveryId, d.messageId),
      event("Send", d.site.org.orgId, d.deliveryId, d.messageId),
    ]) {
      expect((await post(signed(body))).status).toBe(200);
      expect((await statusOf(d.site, d.deliveryId)).status).toBe("sent");
    }
    const permanent = event("Bounce", d.site.org.orgId, d.deliveryId, d.messageId, {
      bounce: { bounceType: "Permanent" },
    });
    expect((await post(signed(permanent))).status).toBe(200);
    expect((await post(signed(permanent, { MessageId: "m-2" }))).status).toBe(200);
    expect((await statusOf(d.site, d.deliveryId)).status).toBe("bounced");
  });

  // AC13
  it("changes nothing for tags that name another organisation, an unknown delivery or a wrong message id", async () => {
    const a = await sentDelivery("ses4a");
    const b = await sentDelivery("ses4b");
    const perm = { bounce: { bounceType: "Permanent" } };
    const bodies = [
      // B's tag, A's delivery id and message id.
      event("Bounce", b.site.org.orgId, a.deliveryId, a.messageId, perm),
      // A's tag with B's delivery.
      event("Bounce", a.site.org.orgId, b.deliveryId, b.messageId, perm),
      // Unknown delivery, wrong message id, malformed ids.
      event("Bounce", a.site.org.orgId, "00000000-0000-4000-8000-000000000000", a.messageId, perm),
      event("Bounce", a.site.org.orgId, a.deliveryId, "someone-elses-message", perm),
      event("Bounce", "not-a-uuid", a.deliveryId, a.messageId, perm),
      { eventType: "Bounce", mail: { messageId: a.messageId }, ...perm },
    ];
    for (const body of bodies) expect((await post(signed(body))).status).toBe(200);
    expect((await statusOf(a.site, a.deliveryId)).status).toBe("sent");
    expect((await statusOf(b.site, b.deliveryId)).status).toBe("sent");
  });

  // AC13
  it("is never re-queued by a retry or the dispatcher once bounced", async () => {
    const d = await sentDelivery("ses5");
    const perm = event("Bounce", d.site.org.orgId, d.deliveryId, d.messageId, {
      bounce: { bounceType: "Permanent" },
    });
    await post(signed(perm));
    expect(
      await retryFailedEmails(d.site.org.ownerCtx, { announcementId: d.announcementId }, commsDeps),
    ).toEqual({
      requeued: 0,
    });
    // A reminder delivery that bounced is not re-queued by retryReminderEmails either.
    const resident = await addResident(d.site.org, { preferred: d.site.p1 });
    const invoiceId = await insertInvoice(d.site.org, {
      propertyId: d.site.p1,
      residentId: resident.residentId,
      kind: "adhoc",
      dueDate: "2027-03-01",
    });
    await sweepOnce(d.site.org, fakeClock("2027-03-01T04:00:00Z"));
    const [reminder] = await deliveriesOf(d.site.org.orgId, invoiceId);
    await withTenant(
      d.site.org,
      (tx) =>
        tx.execute(sql`update email_deliveries set status = 'bounced', error_code = 'MAIL_BOUNCED'
                        where id = ${reminder!.id}::uuid`),
      database,
    );
    expect(await retryReminderEmails(d.site.org.ownerCtx, {}, commsDeps)).toEqual({ requeued: 0 });
    const sent: string[] = [];
    await runJobs({
      budgetMs: 30_000,
      orgId: d.site.org.orgId,
      clock: fakeClock("2027-03-01T05:00:00Z"),
      database,
      limits: { JOB_BATCH_SECONDS: 40, JOB_KICK_SECONDS: 10 },
      services: {
        limits: {
          MAIL_DISPATCH_BATCH: 30,
          MAIL_MAX_PER_SECOND: 1000,
          MAIL_MAX_ATTEMPTS: 5,
          GRACE_DAYS: 7,
          JOB_MAX_ATTEMPTS: 5,
        },
        deliverMail: async (m) => {
          sent.push(m.to);
          return { ok: true, providerMessageId: "x" };
        },
      },
      ensureDaily: false,
    });
    expect(sent).toHaveLength(0);
    expect((await statusOf(d.site, d.deliveryId)).status).toBe("bounced");
    expect((await statusOf(d.site, reminder!.id)).status).toBe("bounced");
  });

  // AC13
  it("logs no address or diagnostic text", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    }) as never);
    try {
      const d = await sentDelivery("ses6");
      const body = event("Bounce", d.site.org.orgId, d.deliveryId, d.messageId, {
        bounce: { bounceType: "Permanent", diagnostic: "550 secret.person@example.com unknown" },
        mail: {
          messageId: d.messageId,
          destination: ["secret.person@example.com"],
          tags: { org: [d.site.org.orgId], delivery: [d.deliveryId] },
        },
      });
      await post(signed(body));
    } finally {
      spy.mockRestore();
    }
    expect(lines.join("")).not.toContain("secret.person");
    expect(lines.join("")).not.toContain("550");
  });
});

describe("SES tags (AC13)", () => {
  const fake = () => {
    const send = vi.fn(async () => ({ MessageId: "m-1" }));
    return { client: { send } as unknown as SesClient, send };
  };
  const inputOf = (send: ReturnType<typeof fake>["send"]) =>
    (send.mock.calls[0] as unknown as [{ input: Record<string, unknown> }])[0].input;

  // AC13
  it("passes the configuration set and the org and delivery tags for tagged mail only", async () => {
    const { client, send } = fake();
    const mailer = createSesMailer({
      from: "no-reply@hostel.example",
      client,
      configurationSet: "hostel-events",
    });
    await mailer.send({
      kind: "announcement",
      subject: "s",
      text: "t",
      to: "a@b.example",
      tags: { org: "org-1", delivery: "del-1" },
    });
    expect(inputOf(send)).toMatchObject({
      ConfigurationSetName: "hostel-events",
      EmailTags: [
        { Name: "org", Value: "org-1" },
        { Name: "delivery", Value: "del-1" },
      ],
    });
    send.mockClear();
    await mailer.send({ kind: "reset_code", subject: "s", text: "t", to: "a@b.example" });
    expect(inputOf(send)).not.toHaveProperty("ConfigurationSetName");
    expect(inputOf(send)).not.toHaveProperty("EmailTags");
    // Without a configuration set, tagged mail carries neither.
    const plain = fake();
    await createSesMailer({ from: "no-reply@hostel.example", client: plain.client }).send({
      kind: "announcement",
      subject: "s",
      text: "t",
      to: "a@b.example",
      tags: { org: "org-1", delivery: "del-1" },
    });
    expect(inputOf(plain.send)).not.toHaveProperty("EmailTags");
  });
});
