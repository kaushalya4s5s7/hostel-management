import "server-only";
import { desc } from "drizzle-orm";
import type { Database } from "../db/client";
import { capturedMail } from "../db/schema";
import type { Mailer } from "./message";

/** How many captured messages `/dev/mailbox` shows. */
export const MAILBOX_LIMIT = 100;

export type CapturedMail = typeof capturedMail.$inferSelect;

/**
 * Keeps each message in `captured_mail` instead of sending it (ADR-021). Global table: the
 * mailbox is a development tool and the rows carry no tenant (AC17).
 */
export function createCaptureMailer(database: () => Database): Mailer {
  return {
    async send(message) {
      await database()
        .insert(capturedMail)
        .values({
          recipient: message.to,
          subject: message.subject,
          kind: message.kind,
          textBody: message.text,
          htmlBody: message.html ?? null,
        });
    },
  };
}

/** Captured messages, newest first. */
export async function listCapturedMail(
  database: () => Database,
  limit = MAILBOX_LIMIT,
): Promise<CapturedMail[]> {
  return database()
    .select()
    .from(capturedMail)
    .orderBy(desc(capturedMail.createdAt), desc(capturedMail.id))
    .limit(limit);
}
