import { CheckCircle2, CircleAlert, CircleDashed, Clock, MinusCircle } from "lucide-react";
import { formatInstant } from "@/lib/dates";
import { DELIVERY_STATUS_LABELS, deliveryErrorLabel } from "@/lib/notifications";
import { formatDay } from "@/lib/stays";
import { NOT_SENT_LABELS } from "@/lib/reminders";
import type { ReminderLog } from "@/server/communications";

/** The stage and its email as words: "Sent in the app 10 Feb 2027, 9:30 am · Email: Sent". */
function EmailLine({ email }: { email: NonNullable<ReminderLog["stages"][number]["email"]> }) {
  const failed = email.status === "failed" || email.status === "bounced";
  return (
    <span className="block">
      Email: {DELIVERY_STATUS_LABELS[email.status]}
      {failed || email.status === "skipped" ? `: ${deliveryErrorLabel(email.errorCode)}` : ""}
      {email.status === "failed" ? `, ${email.attempts} attempts` : ""}
      {email.gaveUp ? ` (gave up after ${email.attempts} attempts)` : ""}
      {` · ${email.toMasked}`}
    </span>
  );
}

/**
 * The "Reminders" panel of an invoice (finance staff): one row per stage with its planned date,
 * what was written and what became of the email. Computed from rows that exist; only masked
 * addresses and codes appear.
 */
export function ReminderPanel({ log, retry }: { log: ReminderLog; retry?: React.ReactNode }) {
  return (
    <section aria-labelledby="reminders" className="flex flex-col gap-3">
      <h2 id="reminders" className="font-heading text-xl font-semibold">
        Reminders
      </h2>
      <ul className="flex flex-col gap-2 text-sm">
        {log.stages.map((stage) => {
          const Icon =
            stage.state === "planned"
              ? Clock
              : stage.state === "not_sent"
                ? MinusCircle
                : stage.email?.status === "failed" || stage.email?.status === "bounced"
                  ? CircleAlert
                  : stage.email?.status === "queued" || stage.email?.status === "sending"
                    ? CircleDashed
                    : CheckCircle2;
          return (
            <li key={stage.offset} className="flex gap-3 rounded-panel border bg-card p-4">
              <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div>
                <p className="font-medium">
                  {stage.title} · {formatDay(stage.plannedDate)}
                </p>
                {stage.state === "planned" ? <p>Planned</p> : null}
                {stage.state === "not_sent" ? (
                  <p>Not sent{stage.reason ? `: ${NOT_SENT_LABELS[stage.reason]}` : ""}</p>
                ) : null}
                {stage.state === "sent" ? (
                  <p>
                    {stage.notifiedAt
                      ? `Sent in the app ${formatInstant(stage.notifiedAt)}`
                      : "Not sent in the app"}
                    {stage.email ? <EmailLine email={stage.email} /> : null}
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {retry}
    </section>
  );
}
