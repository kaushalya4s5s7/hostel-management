import "server-only";
import { desc } from "drizzle-orm";
import type { Database } from "../db/client";
import { capturedMail } from "../db/schema";
import type { Mailer } from "./message";

/** The provider message id of a captured message (there is no provider). */
export const CAPTURED = "captured";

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
      return CAPTURED;
    },
  };
}

/** Captured messages, newest first, at most `limit` (the caller passes `MAX_PAGE_SIZE`). */
export async function listCapturedMail(
  database: () => Database,
  limit: number,
): Promise<CapturedMail[]> {
  return database()
    .select()
    .from(capturedMail)
    .orderBy(desc(capturedMail.createdAt), desc(capturedMail.id))
    .limit(limit);
}
