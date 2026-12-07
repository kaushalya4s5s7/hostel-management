import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { throttleAddress } from "@/lib/client-ip";
import type { Database } from "../db/client";

/**
 * Account-level throttles in the database (doc 02 §2.8), so every compute instance sees the
 * same counters: failed sign-ins per account + IP, sign-ups per IP. A fixed window that starts
 * with the first counted attempt; `now` comes from the caller's Clock.
 */
export interface ThrottleRule {
  max: number;
  windowSeconds: number;
}

export type ThrottleResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/** A key for `scope` and its parts, hashed: the table never holds an email or address. */
export function throttleKey(scope: string, ...parts: (string | null | undefined)[]): string {
  const digest = createHash("sha256")
    .update(parts.map((part) => part ?? "").join("\u0000"))
    .digest("hex");
  return `${scope}:${digest}`;
}

/**
 * A per-client key: the address is normalised first (an IPv6 /64 is one client; an IPv4-mapped
 * address is its IPv4 address), so no limit can be keyed on a raw address (retro R48). `null`
 * (address not resolved) is one shared bucket.
 */
export function addressThrottleKey(
  scope: string,
  address: string | null,
  ...parts: (string | null | undefined)[]
): string {
  return throttleKey(scope, address === null ? null : throttleAddress(address), ...parts);
}

/**
 * Counts one attempt and says whether it is within the rule. One statement, so concurrent
 * attempts can't all slip past a stale count. Attempts made while blocked are counted too,
 * but the window does not move: `Retry-After` stays where it was.
 */
export async function hitThrottle(
  database: Database,
  key: string,
  rule: ThrottleRule,
  now: Date,
): Promise<ThrottleResult> {
  const windowStartCutoff = new Date(now.getTime() - rule.windowSeconds * 1000);
  const { rows } = await database.execute<{ count: number; window_start: Date | string }>(sql`
    insert into auth_throttles (key, count, window_start)
    values (${key}, 1, ${now.toISOString()})
    on conflict (key) do update set
      count = case when auth_throttles.window_start <= ${windowStartCutoff.toISOString()}
                   then 1 else auth_throttles.count + 1 end,
      window_start = case when auth_throttles.window_start <= ${windowStartCutoff.toISOString()}
                          then excluded.window_start else auth_throttles.window_start end
    returning count, window_start`);
  const row = rows[0];
  if (!row) throw new Error("auth_throttles: upsert returned no row");
  if (row.count <= rule.max) return { allowed: true };
  const endsAt = new Date(row.window_start).getTime() + rule.windowSeconds * 1000;
  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, Math.ceil((endsAt - now.getTime()) / 1000)),
  };
}

/** Forgets a key's attempts (a successful sign-in ends the run of failures). */
export async function clearThrottle(database: Database, key: string): Promise<void> {
  await database.execute(sql`delete from auth_throttles where key = ${key}`);
}

/** Deletes counters whose window ended long ago; cheap thanks to the window_start index. */
export async function pruneThrottles(database: Database, olderThan: Date): Promise<void> {
  await database.execute(
    sql`delete from auth_throttles where window_start < ${olderThan.toISOString()}`,
  );
}
