import "server-only";
import { sql, type SQL } from "drizzle-orm";

/**
 * Whether the user wants this kind of email, as SQL over a `user_id` expression and a `kind`
 * expression. Urgent announcements ignore the preference; only this organisation's rows are read;
 * no row means the default (on).
 */
export function wantsEmailSql(orgId: string, userId: SQL, kind: SQL): SQL {
  return sql`(${kind} = 'announcement_urgent' or not exists (
      select 1 from notification_preferences np
       where np.org_id = ${orgId}::uuid and np.user_id = ${userId}
         and np.kind = ${kind} and np.channel = 'email' and np.enabled = false))`;
}
