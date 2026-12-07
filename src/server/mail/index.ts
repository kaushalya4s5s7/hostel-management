import "server-only";
import { db, type Database } from "../db/client";
import { env, type Env } from "../env";
import { requestLogger, type Logger } from "../logger";
import { createCaptureMailer, listCapturedMail, type CapturedMail } from "./capture";
import type { MailMessage, MailResult, Mailer } from "./message";
import { createSesMailer } from "./ses";

export type {
  MailContent,
  MailErrorCode,
  MailKind,
  MailMessage,
  MailResult,
  Mailer,
} from "./message";
export {
  residentInvitationMail,
  resetCodeMail,
  staffInvitationMail,
  // feature 8 (maintenance)
  ticketEmergencyMail,
  verificationCodeMail,
  // communications
  announcementMail,
  // communications part 2
  duesReminderMail,
} from "./templates";
export type { CapturedMail } from "./capture";

export type MailDelivery = (message: MailMessage) => Promise<boolean>;

// communications: a delivery that reports the provider's message id or an error code.
export type MailDeliverer = (message: MailMessage) => Promise<MailResult>;

/**
 * Routes a message to a backend and never throws: a mail failure must not undo the work that
 * triggered it (spec: "SES unavailable: sign-up still succeeds"). Demo-organisation mail always
 * goes to `capture`. A failure logs `mail.send_failed` with the kind, organisation and error
 * name only: no address, subject, body, code or token (AC17).
 */
export function createMailDelivery(options: {
  backend: Mailer;
  capture: Mailer;
  log: () => Logger | Promise<Logger>;
}): MailDelivery {
  return async (message) => {
    const mailer = message.demo ? options.capture : options.backend;
    try {
      await mailer.send(message);
      return true;
    } catch (error) {
      const log = await options.log();
      log.error(
        {
          reason: "mail.send_failed",
          kind: message.kind,
          orgId: message.orgId,
          // The name only: provider messages can quote the recipient.
          errorName: error instanceof Error ? error.name : typeof error,
        },
        "mail send failed",
      );
      return false;
    }
  };
}

// communications
const REJECTED_NAMES = new Set([
  "MessageRejected",
  "BadRequestException",
  "MailFromDomainNotVerifiedException",
  "AccountSuspendedException",
  "SendingPausedException",
]);

/**
 * `MAIL_REJECTED` when the provider refused this message (a 4xx that isn't throttling), else
 * `MAIL_UNAVAILABLE` (network, throttling, a 5xx, anything unknown). A code only: the provider's
 * message can quote the recipient, so it is never kept.
 */
export function classifyMailError(error: unknown): "MAIL_REJECTED" | "MAIL_UNAVAILABLE" {
  const name = error instanceof Error ? error.name : "";
  const status = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata
    ?.httpStatusCode;
  if (/throttl|toomanyrequests/i.test(name) || status === 429) return "MAIL_UNAVAILABLE";
  if (REJECTED_NAMES.has(name)) return "MAIL_REJECTED";
  if (typeof status === "number" && status >= 400 && status < 500) return "MAIL_REJECTED";
  return "MAIL_UNAVAILABLE";
}

/**
 * Like `createMailDelivery`, but reports what happened: the provider's message id, or a code
 * (`NO_ADDRESS` for an empty address, `MAIL_REJECTED`, `MAIL_UNAVAILABLE`). It never throws, and
 * logs `mail.send_failed` with the kind, organisation and error name only, never the address.
 * Demo-organisation mail always goes to `capture`.
 */
export function createMailDeliverer(options: {
  backend: Mailer;
  capture: Mailer;
  log: () => Logger | Promise<Logger>;
}): MailDeliverer {
  return async (message) => {
    if (!message.to.trim()) return { ok: false, errorCode: "NO_ADDRESS" };
    const mailer = message.demo ? options.capture : options.backend;
    try {
      const providerMessageId = await mailer.send(message);
      return { ok: true, providerMessageId: providerMessageId ?? "accepted" };
    } catch (error) {
      const log = await options.log();
      log.error(
        {
          reason: "mail.send_failed",
          kind: message.kind,
          orgId: message.orgId,
          errorName: error instanceof Error ? error.name : typeof error,
        },
        "mail send failed",
      );
      return { ok: false, errorCode: classifyMailError(error) };
    }
  };
}

/**
 * The backend `MAIL_BACKEND` names: SES from `MAIL_FROM`, or `captured_mail`. The env module
 * already rejects `ses` without `MAIL_FROM` (AC17).
 */
export function createConfiguredMailer(
  config: Pick<Env, "MAIL_BACKEND" | "MAIL_FROM"> & { SES_CONFIGURATION_SET?: string },
  database: () => Database,
): Mailer {
  return config.MAIL_BACKEND === "ses" && config.MAIL_FROM
    ? createSesMailer({ from: config.MAIL_FROM, configurationSet: config.SES_CONFIGURATION_SET })
    : createCaptureMailer(database);
}

let delivery: MailDelivery | undefined;

/** Sends `message` with the configured backend (`MAIL_BACKEND`); `false` when it failed. */
export function sendMail(message: MailMessage): Promise<boolean> {
  delivery ??= createMailDelivery({
    backend: createConfiguredMailer(env(), db),
    capture: createCaptureMailer(db),
    log: () => requestLogger(),
  });
  return delivery(message);
}

let deliverer: MailDeliverer | undefined;

/** Sends `message` with the configured backend and reports the outcome; never throws. */
export function deliverMail(message: MailMessage): Promise<MailResult> {
  deliverer ??= createMailDeliverer({
    backend: createConfiguredMailer(env(), db),
    capture: createCaptureMailer(db),
    log: () => requestLogger(),
  });
  return deliverer(message);
}

/** `/dev/mailbox` exists everywhere except production (AC17). */
export function mailboxAvailable(): boolean {
  return env().APP_ENV !== "production";
}

/**
 * Captured mail for `/dev/mailbox`, newest first, at most `MAX_PAGE_SIZE`; `null` in
 * production (the page 404s).
 */
export async function capturedMailbox(): Promise<CapturedMail[] | null> {
  if (!mailboxAvailable()) return null;
  return listCapturedMail(db, env().MAX_PAGE_SIZE);
}
