import "server-only";
import { sql } from "drizzle-orm";
import type { NotificationKind } from "@/lib/notifications";
import type { Transaction } from "../db/tenant";

/*
 * Writing an in-app notification from another module's transaction (spec "Ticket
 * notifications"). The caller's transaction owns the write, so the notification commits or
 * rolls back with the change it announces; a retried writer is absorbed by the dedup key.
 */

/** An in-app path only: starts with one `/` (never `//host` or a scheme). */
const IN_APP_PATH = /^\/(?!\/)[^\s\\]*$/;

export interface NotifyInput {
  userIds: readonly string[];
  kind: NotificationKind;
  /** A fixed sentence: never personal data, ticket text or an amount (F13.3). */
  title: string;
  /** An in-app path, or null. */
  link: string | null;
  /** Unique per user: a repeat of the same event writes nothing. */
  dedupKey: string;
  now?: Date;
}

/**
 * Inserts one notification per distinct user, skipping the actor (`ctx.userId`: nobody is
 * notified of their own change). `ON CONFLICT DO NOTHING` on `(org_id, user_id, dedup_key)`.
 * Returns how many rows were written.
 */
export async function notify(
  tx: Transaction,
  ctx: { orgId: string; userId: string },
  input: NotifyInput,
): Promise<number> {
  if (input.link !== null && !IN_APP_PATH.test(input.link)) {
    throw new Error("notify: link must be an in-app path");
  }
  const recipients = [...new Set(input.userIds)].filter((id) => id !== ctx.userId);
  if (recipients.length === 0) return 0;
  const rows = sql.join(
    recipients.map((id) => sql`(${id})`),
    sql`, `,
  );
  const result = await tx.execute(sql`
    insert into notifications (org_id, user_id, kind, title, link, dedup_key, created_at)
    select ${ctx.orgId}::uuid, v.user_id, ${input.kind}, ${input.title}, ${input.link},
           ${input.dedupKey}, ${input.now ?? new Date()}::timestamptz
      from (values ${rows}) as v(user_id)
    on conflict (org_id, user_id, dedup_key) do nothing`);
  return result.rowCount ?? 0;
}
