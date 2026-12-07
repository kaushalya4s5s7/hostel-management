import "server-only";
import { db, type Database } from "../db/client";
import { env, type Env } from "../env";
import { requestLogger, type Logger } from "../logger";
import { createCaptureMailer, listCapturedMail, type CapturedMail } from "./capture";
import type { MailMessage, Mailer } from "./message";
import { createSesMailer } from "./ses";

export type { MailContent, MailKind, MailMessage, Mailer } from "./message";
export {
  residentInvitationMail,
  resetCodeMail,
  staffInvitationMail,
  // feature 8 (maintenance)
  ticketEmergencyMail,
  verificationCodeMail,
} from "./templates";
export type { CapturedMail } from "./capture";

export type MailDelivery = (message: MailMessage) => Promise<boolean>;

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

/**
 * The backend `MAIL_BACKEND` names: SES from `MAIL_FROM`, or `captured_mail`. The env module
 * already rejects `ses` without `MAIL_FROM` (AC17).
 */
export function createConfiguredMailer(
  config: Pick<Env, "MAIL_BACKEND" | "MAIL_FROM">,
  database: () => Database,
): Mailer {
  return config.MAIL_BACKEND === "ses" && config.MAIL_FROM
    ? createSesMailer({ from: config.MAIL_FROM })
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
