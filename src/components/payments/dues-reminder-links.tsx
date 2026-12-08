import { formatPaise } from "@/lib/money";
import { duesReminderText, smsHref, whatsAppHref } from "@/lib/reminder-links";
import { env } from "@/server/env";
import { getPageCtx } from "@/server/identity";
import { residentStatement } from "@/server/payments";
import { orNotFound } from "@/app/o/[orgSlug]/properties/page-guard";
import { buttonVariants } from "@/components/ui/button";

/**
 * "Remind about dues" on the resident page (review-round-1 AC11, `ledger.view`): when the
 * resident owes something, two links that open WhatsApp or the phone's messages with the
 * reminder already written. Nothing is sent by the product and nothing is recorded: the member
 * of staff sends it from their own number. Shown only here, where the full phone already is.
 */
export async function DuesReminderLinks({
  orgSlug,
  residentId,
  residentName,
  phone,
}: {
  orgSlug: string;
  residentId: string;
  residentName: string;
  phone: string;
}) {
  const ctx = await getPageCtx(orgSlug);
  const statement = await orNotFound(residentStatement(ctx, { residentId }));
  if (statement.duesPaise <= 0) return null;
  const origin = env().BETTER_AUTH_URL?.replace(/\/$/, "");
  const text = duesReminderText({
    residentName,
    orgName: ctx.orgName,
    duesPaise: statement.duesPaise,
    ...(origin ? { portalUrl: `${origin}/portal/payments` } : {}),
  });
  const whatsApp = whatsAppHref(phone, text);
  const sms = smsHref(phone, text);
  if (!whatsApp || !sms) return null;
  return (
    <section aria-labelledby="remind" className="mt-12">
      <h2 id="remind" className="font-heading text-xl font-semibold">
        Remind about dues
      </h2>
      <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
        {residentName} owes {formatPaise(statement.duesPaise)}. These open the app on your device
        with the message written; you send it from your own number. Email and in-app reminders go
        out by themselves.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <a
          href={whatsApp}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonVariants({ variant: "outline", className: "min-h-11" })}
        >
          Remind on WhatsApp
        </a>
        <a href={sms} className={buttonVariants({ variant: "outline", className: "min-h-11" })}>
          Remind by SMS
        </a>
      </div>
    </section>
  );
}
