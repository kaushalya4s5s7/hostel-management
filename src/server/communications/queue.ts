import "server-only";
import { sql } from "drizzle-orm";
import type { Transaction } from "../db/tenant";
import { audienceSql } from "./audience-sql";
import { wantsEmailSql } from "./wants-email";

/*
 * Queueing an announcement's emails (spec F13.2): one delivery row per recipient, in the caller's
 * transaction. Nothing is sent here.
 */

export interface QueuedEmails {
  queued: number;
  skipped: number;
}

/**
 * Queues one email delivery per recipient of an announcement, in the publish transaction: set
 * based, `queued` or `skipped` (`OPTED_OUT`), with a masked address (`r•••@domain`) and the dedup
 * key `announcement:<id>:<userId>:email`. The full address is looked up when the mail is sent.
 */
export async function queueAnnouncementEmails(
  tx: Transaction,
  input: {
    orgId: string;
    announcementId: string;
    urgent: boolean;
    propertyIds: readonly string[];
    roles: Parameters<typeof audienceSql>[2];
    now: Date;
  },
): Promise<QueuedEmails> {
  const kind = input.urgent ? "announcement_urgent" : "announcement";
  const wants = wantsEmailSql(input.orgId, sql`a.user_id`, sql`${kind}`);
  const { rows } = await tx.execute<{ queued: number; skipped: number }>(sql`
    with inserted as (
      insert into email_deliveries
        (org_id, source_type, source_id, user_id, to_masked, kind, status, error_code, dedup_key,
         created_at, updated_at)
      select ${input.orgId}::uuid, 'announcement', ${input.announcementId}::uuid, a.user_id,
             left(u.email, 1) || '•••@' || split_part(u.email, '@', 2), ${kind},
             case when ${wants} then 'queued' else 'skipped' end,
             case when ${wants} then null else 'OPTED_OUT' end,
             'announcement:' || ${input.announcementId} || ':' || a.user_id || ':email',
             ${input.now}::timestamptz, ${input.now}::timestamptz
        from (${audienceSql(input.orgId, input.propertyIds, input.roles)}) a
        join "user" u on u.id = a.user_id
      on conflict (org_id, dedup_key) do nothing
      returning status)
    select count(*) filter (where status = 'queued')::int as queued,
           count(*) filter (where status = 'skipped')::int as skipped
      from inserted`);
  return { queued: rows[0]?.queued ?? 0, skipped: rows[0]?.skipped ?? 0 };
}
