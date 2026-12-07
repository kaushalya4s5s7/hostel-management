import "server-only";
import { createVerify } from "node:crypto";
import { sql } from "drizzle-orm";
import { db, type Database } from "../db/client";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { logger } from "../logger";
import { UUID } from "./common";

/*
 * SES bounces and complaints through SNS (ADR-027, spec "SES bounces and complaints"). The route
 * has no session and no organisation, so the SNS signature and topic are verified first, then the
 * event's id tags route it to one tenant, where the delivery is updated only when its id, its
 * provider message id and the status `sent` all match. RLS is never bypassed.
 */

export const MAX_BODY_BYTES = 256 * 1024;

export type SnsMessage = {
  Type: string;
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  SubscribeURL?: string;
  Token?: string;
};

/** Only an SNS host over https with a `.pem` path may serve a certificate or a confirmation. */
const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com$/;

export function isSnsUrl(value: unknown, pem: boolean): value is string {
  if (typeof value !== "string") return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    SNS_HOST.test(url.hostname) &&
    !url.username &&
    !url.password &&
    (url.port === "" || url.port === "443") &&
    (!pem || url.pathname.endsWith(".pem"))
  );
}

const NOTIFICATION_FIELDS = ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"];
const CONFIRMATION_FIELDS = [
  "Message",
  "MessageId",
  "SubscribeURL",
  "Timestamp",
  "Token",
  "TopicArn",
  "Type",
];

/** SNS's string to sign: `key\nvalue\n` for each field in order, a missing `Subject` left out. */
export function stringToSign(message: SnsMessage): string | null {
  const fields = message.Type === "Notification" ? NOTIFICATION_FIELDS : CONFIRMATION_FIELDS;
  let out = "";
  for (const field of fields) {
    const value = (message as Record<string, unknown>)[field];
    if (value === undefined && field === "Subject") continue;
    if (typeof value !== "string") return null;
    out += `${field}\n${value}\n`;
  }
  return out;
}

const certificates = new Map<string, string>();

/** Fetches a signing certificate once per process (the URL has passed `isSnsUrl`). */
export async function fetchSnsCertificate(url: string): Promise<string> {
  const cached = certificates.get(url);
  if (cached) return cached;
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("certificate fetch failed");
  const pem = await response.text();
  certificates.set(url, pem);
  return pem;
}

/** Whether the message's signature verifies against its certificate (versions 1 and 2). */
export async function verifySnsMessage(
  message: SnsMessage,
  options: { fetchCert?: (url: string) => Promise<string> } = {},
): Promise<boolean> {
  try {
    if (message.SignatureVersion !== "1" && message.SignatureVersion !== "2") return false;
    if (!isSnsUrl(message.SigningCertURL, true)) return false;
    const signed = stringToSign(message);
    if (signed === null || typeof message.Signature !== "string") return false;
    const pem = await (options.fetchCert ?? fetchSnsCertificate)(message.SigningCertURL);
    const verifier = createVerify(message.SignatureVersion === "1" ? "RSA-SHA1" : "RSA-SHA256");
    verifier.update(signed, "utf8");
    return verifier.verify(pem, Buffer.from(message.Signature, "base64"));
  } catch {
    return false;
  }
}

/** The part of an SES event this module reads. */
type SesEvent = {
  eventType?: unknown;
  notificationType?: unknown;
  mail?: { messageId?: unknown; tags?: Record<string, unknown> };
  bounce?: { bounceType?: unknown };
};

const first = (value: unknown): string | null =>
  Array.isArray(value) && typeof value[0] === "string" ? value[0] : null;

/**
 * A permanent bounce or a complaint marks the delivery `bounced` (`MAIL_BOUNCED` /
 * `MAIL_COMPLAINT`) inside the tagged organisation's tenant, only where the delivery id, the
 * provider message id and the status `sent` all match. Anything else changes nothing. Returns
 * whether a row changed.
 */
export async function applySesEvent(
  event: SesEvent,
  options: { database?: Database } = {},
): Promise<boolean> {
  const type = event.eventType ?? event.notificationType;
  const code =
    type === "Bounce" && event.bounce?.bounceType === "Permanent"
      ? "MAIL_BOUNCED"
      : type === "Complaint"
        ? "MAIL_COMPLAINT"
        : null;
  if (!code) return false;
  const orgId = first(event.mail?.tags?.org);
  const deliveryId = first(event.mail?.tags?.delivery);
  const messageId = event.mail?.messageId;
  if (!orgId || !deliveryId || typeof messageId !== "string" || !messageId) return false;
  if (!UUID.test(orgId) || !UUID.test(deliveryId)) return false;
  const changed = await withTenant(
    { orgId },
    async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        update email_deliveries
           set status = 'bounced', error_code = ${code}, locked_until = null, updated_at = now()
         where org_id = ${orgId}::uuid and id = ${deliveryId}::uuid
           and provider_message_id = ${messageId} and status = 'sent'
        returning id`);
      return rows.length > 0;
    },
    options.database ?? db(),
  );
  try {
    logger().info({ reason: "mail.event", orgId, type: String(type) }, "mail event");
  } catch {
    // Logging must not undo the update (and the logger needs the app's configuration).
  }
  return changed;
}

export interface MailEventDeps {
  /** The topic the route accepts (default `SES_EVENTS_TOPIC_ARN`); unset: 404. */
  topicArn?: string;
  fetchCert?: (url: string) => Promise<string>;
  /** Fetches a subscription confirmation URL (default `fetch`). */
  confirm?: (url: string) => Promise<void>;
  database?: Database;
}

const json = (status: number, body: Record<string, unknown> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function confirmSubscription(url: string): Promise<void> {
  await fetch(url, { signal: AbortSignal.timeout(5000) });
}

/**
 * `POST /api/mail/events` (ADR-027): 404 when no topic is configured, 413 over 256 KB, 400 for
 * anything but an SNS JSON document, 403 unless the signature verifies and the topic is ours;
 * then a subscription confirmation is confirmed and a notification applied. Everything it chose
 * to ignore answers 200, so SNS doesn't retry it.
 */
export async function handleMailEvents(
  request: Request,
  deps: MailEventDeps = {},
): Promise<Response> {
  const topicArn = "topicArn" in deps ? deps.topicArn : env().SES_EVENTS_TOPIC_ARN;
  if (!topicArn)
    return json(404, { error: { code: "NOT_FOUND", message: "We couldn't find that." } });

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return json(413, { error: { code: "TOO_LARGE" } });
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return json(413, { error: { code: "TOO_LARGE" } });

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: { code: "VALIDATION_FAILED" } });
  }
  const message = body as Partial<SnsMessage>;
  if (
    !body ||
    typeof body !== "object" ||
    typeof message.Type !== "string" ||
    !["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"].includes(
      message.Type,
    ) ||
    typeof message.TopicArn !== "string" ||
    typeof message.Message !== "string"
  ) {
    return json(400, { error: { code: "VALIDATION_FAILED" } });
  }

  if (message.TopicArn !== topicArn || !(await verifySnsMessage(message as SnsMessage, deps))) {
    return json(403, { error: { code: "FORBIDDEN" } });
  }

  if (message.Type === "SubscriptionConfirmation") {
    if (isSnsUrl(message.SubscribeURL, false)) {
      await (deps.confirm ?? confirmSubscription)(message.SubscribeURL);
    }
    return json(200);
  }
  if (message.Type !== "Notification") return json(200);

  let event: SesEvent;
  try {
    event = JSON.parse(message.Message) as SesEvent;
  } catch {
    return json(200);
  }
  if (event && typeof event === "object") await applySesEvent(event, deps);
  return json(200);
}
