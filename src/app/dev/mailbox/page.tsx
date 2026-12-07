import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { capturedMailbox, mailboxAvailable } from "@/server/mail";

/**
 * Behind the same check as the page (retro R15): a static `metadata` title would survive the
 * page's own notFound() and name the mailbox on the production 404.
 */
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  if (!mailboxAvailable()) notFound();
  return { title: "Dev mailbox", robots: { index: false } };
}

const timeFormat = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "Asia/Kolkata",
});

/**
 * Captured mail, newest first (ADR-021, AC17): how a developer or an end-to-end test reads a
 * verification code, reset code or invitation link. 404 when `APP_ENV=production`.
 */
export default async function DevMailboxPage() {
  await connection();
  const messages = await capturedMailbox();
  if (!messages) notFound();

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 outline-none sm:px-6"
    >
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Dev mailbox</h1>
      <p className="mt-2 text-muted-foreground">
        Mail captured instead of sent ({messages.length} shown, newest first). Not available in
        production.
      </p>
      {messages.length === 0 ? (
        <p className="mt-8">No mail captured yet.</p>
      ) : (
        <ol className="mt-8 flex flex-col gap-4" aria-label="Captured mail">
          {messages.map((message) => (
            <li key={message.id}>
              <article
                className="rounded-lg border bg-card p-4 text-card-foreground"
                aria-labelledby={`mail-${message.id}`}
                data-kind={message.kind}
              >
                <h2 id={`mail-${message.id}`} className="font-semibold">
                  {message.subject}
                </h2>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 text-sm">
                  <dt className="text-muted-foreground">To</dt>
                  <dd className="break-all">{message.recipient}</dd>
                  <dt className="text-muted-foreground">Time</dt>
                  <dd>
                    <time dateTime={message.createdAt.toISOString()}>
                      {timeFormat.format(message.createdAt)}
                    </time>
                  </dd>
                </dl>
                <pre className="mt-3 font-sans text-sm break-words whitespace-pre-wrap">
                  {message.textBody}
                </pre>
              </article>
            </li>
          ))}
        </ol>
      )}
    </main>
  );
}
