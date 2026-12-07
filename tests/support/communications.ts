import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { CommunicationsDeps } from "@/server/communications/common";
import { withTenant } from "@/server/db/tenant";
import { database, next, run, type Org } from "./inventory";
import { newResident, newResidentAccount } from "./maintenance";

/**
 * Setup shared by the communications tests: the service deps (test pool, the spec's limits),
 * residents in every state the audience rule distinguishes, and readers of the tables as the
 * database holds them.
 */
export const commsDeps: CommunicationsDeps = {
  database,
  limits: {
    PAGE_SIZE: 20,
    MAX_PAGE_SIZE: 100,
    ANNOUNCEMENT_MAX_RECIPIENTS: 20000,
    ANNOUNCEMENTS_PER_DAY: 20,
    ANNOUNCEMENT_EMAIL_BATCH: 30,
    MAIL_MAX_PER_SECOND: 1000,
    MAIL_MAX_ATTEMPTS: 5,
    BETTER_AUTH_URL: "http://127.0.0.1:3000",
  },
};

export interface TestResident {
  residentId: string;
  /** Null for a resident without a portal account. */
  userId: string | null;
  membershipId: string | null;
}

/**
 * A resident record: with or without a portal account, in a status, with a preferred property
 * and optionally an active stay in another one.
 */
export async function addResident(
  org: Org,
  options: {
    account?: boolean;
    status?: "prospect" | "active" | "notice" | "checked_out";
    preferred?: string | null;
    stay?: { propertyId: string; bedId: string };
    name?: string;
  } = {},
): Promise<TestResident> {
  const { account = true, status = "active", preferred = null, stay, name } = options;
  let result: TestResident;
  if (account) {
    const created = await newResidentAccount(org, preferred, name ?? `Resident ${next()}`);
    result = {
      residentId: created.residentId,
      userId: created.userId,
      membershipId: created.membershipId,
    };
  } else {
    const phone = `+91988${String(next()).padStart(7, "0")}`;
    result = {
      residentId: await newResident(org, phone, preferred ?? undefined, name),
      userId: null,
      membershipId: null,
    };
  }
  await withTenant(
    { orgId: org.orgId },
    async (tx) => {
      await tx.execute(
        sql`update residents set status = ${status} where id = ${result.residentId}`,
      );
      if (stay) {
        await tx.execute(sql`
          insert into stays (org_id, property_id, resident_id, bed_id, kind, status, period,
                             monthly_rate_paise, deposit_paise, billing_cycle)
          values (${org.orgId}, ${stay.propertyId}, ${result.residentId}, ${stay.bedId}, 'stay',
                  'active', '[2026-12-01,)'::daterange, 100000, 200000, 'monthly')`);
      }
    },
    database,
  );
  return result;
}

/** A fresh idempotency key. */
export const key = () => randomUUID();

/** Rows of `table` in an organisation, counted as the database holds them. */
export async function countRows(orgId: string, table: string, where = sql`true`): Promise<number> {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.raw(table)} where org_id = ${orgId} and ${where}`,
      ),
    database,
  );
  return rows[0]!.n;
}

export type NotificationRow = {
  id: string;
  user_id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  announcement_id: string | null;
  read_at: Date | string | null;
  dedup_key: string;
};

/** Notifications of an organisation, optionally of one announcement or one user. */
export async function notificationsOf(
  orgId: string,
  filter: { announcementId?: string; userId?: string } = {},
): Promise<NotificationRow[]> {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<NotificationRow>(
        sql`select id, user_id, kind, title, body, link, announcement_id, read_at, dedup_key
              from notifications
             where org_id = ${orgId}
               and (${filter.announcementId ?? null}::uuid is null
                    or announcement_id = ${filter.announcementId ?? null}::uuid)
               and (${filter.userId ?? null}::text is null or user_id = ${filter.userId ?? null})
             order by created_at, id`,
      ),
    database,
  );
  return rows;
}

/** A unique label for titles and names within one test run. */
export const label = (prefix: string) => `${prefix} ${run} ${next()}`;
