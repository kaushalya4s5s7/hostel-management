"use client";

import { useId, useState, useTransition } from "react";
import { toast } from "@/components/ui/toast";
import {
  NOTIFICATION_CHANNEL_LABELS,
  type NotificationChannel,
  type NotificationKind,
} from "@/lib/notifications";
import type { PreferenceRow } from "@/server/communications";
import type { Result } from "@/server/errors";

/**
 * The notification preferences (F13.3): one row per kind with a switch per channel. An essential
 * channel is on, disabled, and says why in words. A change saves at once (a toast confirms it);
 * a refusal shows next to its row and the switch goes back.
 */
export function PreferencesForm({
  orgSlug,
  rows,
  save,
}: {
  /** Staff actions name the organisation; the portal's come from the resident's membership. */
  orgSlug?: string;
  rows: readonly PreferenceRow[];
  save: (input: Record<string, unknown>) => Promise<Result<unknown>>;
}) {
  const [values, setValues] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      rows.flatMap((row) => row.channels.map((c) => [`${row.kind}:${c.channel}`, c.enabled])),
    ),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function change(kind: NotificationKind, channel: NotificationChannel, enabled: boolean) {
    const id = `${kind}:${channel}`;
    setValues((current) => ({ ...current, [id]: enabled }));
    setErrors((current) => ({ ...current, [kind]: "" }));
    startTransition(async () => {
      const result = await save({ ...(orgSlug ? { orgSlug } : {}), kind, channel, enabled });
      if (result.ok) {
        toast({ title: "Preference saved." });
        return;
      }
      setValues((current) => ({ ...current, [id]: !enabled }));
      setErrors((current) => ({ ...current, [kind]: result.error.message }));
    });
  }

  return (
    <ul className="flex flex-col gap-4">
      {rows.map((row) => (
        <li key={row.kind} className="rounded-panel border bg-card p-4">
          <h2 className="font-heading text-lg font-semibold">{row.label}</h2>
          <p className="text-sm text-muted-foreground">{row.description}</p>
          <ul className="mt-3 flex flex-col gap-3">
            {row.channels.map((channel) => (
              <ChannelSwitch
                key={channel.channel}
                label={NOTIFICATION_CHANNEL_LABELS[channel.channel]}
                checked={values[`${row.kind}:${channel.channel}`] ?? channel.enabled}
                essential={channel.rule === "essential"}
                reason={row.reasons[channel.channel]}
                disabled={channel.rule === "essential" || pending}
                onChange={(enabled) => change(row.kind, channel.channel, enabled)}
              />
            ))}
          </ul>
          {errors[row.kind] ? (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {errors[row.kind]}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function ChannelSwitch({
  label,
  checked,
  essential,
  reason,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  essential: boolean;
  reason: string | undefined;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const id = useId();
  return (
    <li className="flex min-h-11 flex-col gap-1">
      <label htmlFor={id} className="flex items-center gap-3 text-sm font-medium">
        <input
          id={id}
          type="checkbox"
          role="switch"
          className="size-5"
          checked={checked}
          disabled={disabled}
          aria-describedby={essential && reason ? `${id}-reason` : undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        {label}
        <span className="font-normal text-muted-foreground">{checked ? "On" : "Off"}</span>
      </label>
      {essential && reason ? (
        <p id={`${id}-reason`} className="pl-8 text-sm text-muted-foreground">
          {reason}
        </p>
      ) : null}
    </li>
  );
}
