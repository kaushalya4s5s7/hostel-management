import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  channelRule,
  NOTIFICATION_CATALOGUE,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_KINDS,
  PREFERENCE_KINDS,
  type ChannelRule,
  type NotificationChannel,
  type NotificationKind,
} from "@/lib/notifications";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import { clockOf, requireSelf, type CommunicationsDeps } from "./common";
import type { InboxCtx } from "./inbox";

/*
 * Consent and preferences (spec F13.3): self, per organisation. An essential pair is always on;
 * an optional one is on by default and the user may turn it off. Every change is audited with
 * before and after, because it is the record of consent. A read-only organisation does not stop
 * it: it changes only the user's own per-user state.
 */

export interface PreferenceChannel {
  channel: NotificationChannel;
  rule: ChannelRule;
  /** Essential pairs are always on; optional ones default to on. */
  enabled: boolean;
}

export interface PreferenceRow {
  kind: NotificationKind;
  label: string;
  description: string;
  channels: PreferenceChannel[];
  /** Why an essential channel can't be turned off. */
  reasons: Partial<Record<NotificationChannel, string>>;
}

/** The catalogue merged with the caller's stored choices (the kinds shown on the pages). */
export async function listPreferences(
  ctx: InboxCtx,
  deps: CommunicationsDeps = {},
): Promise<PreferenceRow[]> {
  requireSelf(ctx);
  const stored = await withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{ kind: string; channel: string; enabled: boolean }>(
        sql`select kind, channel, enabled from notification_preferences
             where org_id = ${ctx.orgId}::uuid and user_id = ${ctx.userId}`,
      );
      return rows;
    },
    deps.database ?? db(),
  );
  const choice = (kind: NotificationKind, channel: NotificationChannel) =>
    stored.find((row) => row.kind === kind && row.channel === channel)?.enabled ?? true;
  return PREFERENCE_KINDS.map((kind) => {
    const entry = NOTIFICATION_CATALOGUE[kind];
    return {
      kind,
      label: entry.label,
      description: entry.description,
      reasons: entry.reasons,
      channels: NOTIFICATION_CHANNELS.flatMap((channel) => {
        const rule = channelRule(kind, channel);
        if (rule === "not_offered") return [];
        return [{ channel, rule, enabled: rule === "essential" ? true : choice(kind, channel) }];
      }),
    };
  });
}

export const setNotificationPreferenceSchema = z.strictObject({
  kind: z.enum(NOTIFICATION_KINDS, { error: "Choose a valid notification." }),
  channel: z.enum(NOTIFICATION_CHANNELS, { error: "Choose a valid channel." }),
  enabled: z.boolean({ error: "Choose on or off." }),
});

export interface PreferenceChange {
  kind: NotificationKind;
  channel: NotificationChannel;
  enabled: boolean;
  /** False when the value was already set: nothing was written. */
  changed: boolean;
}

/**
 * `setNotificationPreference` (self, this organisation only). An essential pair turned off is
 * `CANNOT_DISABLE_ESSENTIAL` and nothing is stored; a pair that isn't offered is
 * `VALIDATION_FAILED`; the same value again is a no-op without an audit row; a change writes one
 * `notification.preference_changed` row with before and after.
 */
export async function setNotificationPreference(
  ctx: Pick<AuthzCtx, "orgId" | "userId" | "role" | "support">,
  rawInput: z.input<typeof setNotificationPreferenceSchema>,
  deps: CommunicationsDeps = {},
): Promise<PreferenceChange> {
  const input = setNotificationPreferenceSchema.parse(rawInput);
  requireSelf(ctx);
  const rule = channelRule(input.kind, input.channel);
  if (rule === "not_offered") {
    throw new AppError("VALIDATION_FAILED", "That notification isn't offered by email.", {
      channel: ["That notification isn't offered by email."],
    });
  }
  if (rule === "essential") {
    if (!input.enabled) {
      throw new AppError(
        "CANNOT_DISABLE_ESSENTIAL",
        "This one is required and can't be turned off.",
      );
    }
    return { ...input, changed: false };
  }
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{ enabled: boolean }>(
        sql`select enabled from notification_preferences
             where org_id = ${ctx.orgId}::uuid and user_id = ${ctx.userId}
               and kind = ${input.kind} and channel = ${input.channel}
             for update`,
      );
      const before = rows[0]?.enabled ?? true;
      if (before === input.enabled) return { ...input, changed: false };
      await tx.execute(
        sql`insert into notification_preferences (org_id, user_id, kind, channel, enabled, updated_at)
            values (${ctx.orgId}::uuid, ${ctx.userId}, ${input.kind}, ${input.channel},
                    ${input.enabled}, ${now}::timestamptz)
            on conflict (user_id, org_id, kind, channel)
            do update set enabled = excluded.enabled, updated_at = excluded.updated_at`,
      );
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "notification.preference_changed",
        entity: { type: "notification_preference", id: ctx.userId },
        before: { kind: input.kind, channel: input.channel, enabled: before },
        after: { kind: input.kind, channel: input.channel, enabled: input.enabled },
      });
      return { ...input, changed: true };
    },
    deps.database ?? db(),
  );
}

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
