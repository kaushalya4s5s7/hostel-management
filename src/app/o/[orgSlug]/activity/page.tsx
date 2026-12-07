import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { formatInstant } from "@/lib/dates";
import { ORG_ROLE_LABELS, ORG_ROLES, type OrgRole } from "@/lib/roles";
import { AUDIT_ACTIONS } from "@/server/audit/actions";
import { loadActivity, type ActivityEntry } from "@/server/audit/activity";
import { getPageCtx, roleAllows } from "@/server/identity";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";

/** Behind the same check as the page (retro R15). */
export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/activity">): Promise<Metadata> {
  const ctx = await getPageCtx((await params).orgSlug);
  if (!roleAllows(ctx.role, "audit.view")) forbidden();
  return { title: "Activity" };
}

type SearchParams = Record<string, string | string[] | undefined>;

const SELECT_CLASS =
  "h-11 w-full min-w-0 rounded-xl border border-input bg-card px-3.5 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 md:text-sm";
const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

function text(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

/** The same filters on another page (GET links work without JavaScript). */
function pageHref(base: string, params: SearchParams, page: number): string {
  const next = new URLSearchParams();
  for (const key of ["actor", "action", "pageSize"]) {
    const value = text(params[key]);
    if (value) next.set(key, value);
  }
  if (page > 1) next.set("page", String(page));
  const query = next.toString();
  return query ? `${base}?${query}` : base;
}

function roleLabel(role: string | null): string | null {
  return role && (ORG_ROLES as readonly string[]).includes(role)
    ? ORG_ROLE_LABELS[role as OrgRole]
    : role;
}

function Person({ entry }: { entry: ActivityEntry }) {
  const role = roleLabel(entry.actorRole);
  if (entry.system) return <span>System</span>;
  return (
    <span className="flex min-w-0 flex-col">
      <span>{entry.actor?.name ?? "Someone outside this organisation"}</span>
      {entry.actor ? (
        <span className="text-xs break-all text-muted-foreground">{entry.actor.email}</span>
      ) : null}
      {role ? <span className="text-xs text-muted-foreground">as {role}</span> : null}
    </span>
  );
}

function Changes({ entry }: { entry: ActivityEntry }) {
  if (entry.before === null && entry.after === null) return null;
  return (
    <details className="mt-1 text-xs">
      <summary className="inline-flex min-h-6 cursor-pointer items-center font-medium text-primary underline-offset-4 hover:underline">
        Changes
      </summary>
      <dl className="mt-1 grid gap-1">
        {entry.before !== null ? (
          <>
            <dt className="text-muted-foreground">Before</dt>
            <dd>
              <pre className="font-mono break-all whitespace-pre-wrap">
                {JSON.stringify(entry.before, null, 2)}
              </pre>
            </dd>
          </>
        ) : null}
        {entry.after !== null ? (
          <>
            <dt className="text-muted-foreground">After</dt>
            <dd>
              <pre className="font-mono break-all whitespace-pre-wrap">
                {JSON.stringify(entry.after, null, 2)}
              </pre>
            </dd>
          </>
        ) : null}
      </dl>
    </details>
  );
}

function Time({ entry }: { entry: ActivityEntry }) {
  return <time dateTime={entry.at.toISOString()}>{formatInstant(entry.at)}</time>;
}

function Entity({ entry }: { entry: ActivityEntry }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="capitalize">{entry.entity.type.replaceAll("_", " ")}</span>
      <span className="font-mono text-xs break-all text-muted-foreground">{entry.entity.id}</span>
    </span>
  );
}

function RequestId({ entry }: { entry: ActivityEntry }) {
  return entry.requestId ? (
    <span className="font-mono text-xs break-all">{entry.requestId}</span>
  ) : (
    <span className="text-muted-foreground">None</span>
  );
}

function Entries({ entries }: { entries: ActivityEntry[] }) {
  return (
    <>
      {/* 768 px and up: a table. */}
      <div className={cn(tableClasses.panel, "mt-8 hidden md:block")}>
        <table className={cn(tableClasses.table, "table-fixed")}>
          <caption className="sr-only">Activity entries, newest first</caption>
          <thead className={tableClasses.head}>
            <tr>
              <th scope="col" className={cn(tableClasses.th, "w-[17%]")}>
                Time
              </th>
              <th scope="col" className={cn(tableClasses.th, "w-[19%]")}>
                Action
              </th>
              <th scope="col" className={cn(tableClasses.th, "w-[20%]")}>
                Person
              </th>
              <th scope="col" className={cn(tableClasses.th, "w-[17%]")}>
                Entity
              </th>
              <th scope="col" className={cn(tableClasses.th, "w-[13%]")}>
                Reason
              </th>
              <th scope="col" className={cn(tableClasses.th, "w-[14%]")}>
                Request ID
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id} className={tableClasses.row}>
                <td className={cn(tableClasses.cell, "align-top")}>
                  <Time entry={entry} />
                </td>
                <td className={cn(tableClasses.cell, "align-top")}>
                  <span className="font-medium">{entry.actionLabel}</span>
                  <Changes entry={entry} />
                </td>
                <td className={cn(tableClasses.cell, "align-top")}>
                  <Person entry={entry} />
                </td>
                <td className={cn(tableClasses.cell, "align-top")}>
                  <Entity entry={entry} />
                </td>
                <td className={cn(tableClasses.cell, "align-top break-words")}>
                  {entry.reason ?? "None"}
                </td>
                <td className={cn(tableClasses.cell, "align-top")}>
                  <RequestId entry={entry} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Below 768 px: one card per entry. */}
      <ol
        className="mt-6 flex flex-col gap-3 md:hidden"
        aria-label="Activity entries, newest first"
      >
        {entries.map((entry) => (
          <li key={entry.id} className="rounded-panel border bg-card p-4 text-sm">
            <h2 className="font-semibold">{entry.actionLabel}</h2>
            <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2">
              <dt className="text-muted-foreground">Time</dt>
              <dd>
                <Time entry={entry} />
              </dd>
              <dt className="text-muted-foreground">Person</dt>
              <dd>
                <Person entry={entry} />
              </dd>
              <dt className="text-muted-foreground">Entity</dt>
              <dd>
                <Entity entry={entry} />
              </dd>
              <dt className="text-muted-foreground">Reason</dt>
              <dd className="break-words">{entry.reason ?? "None"}</dd>
              <dt className="text-muted-foreground">Request ID</dt>
              <dd>
                <RequestId entry={entry} />
              </dd>
            </dl>
            <Changes entry={entry} />
          </li>
        ))}
      </ol>
    </>
  );
}

/**
 * The organisation's audit log (identity-and-access-09, AC14): owner and admin see every entry,
 * newest first, 20 per page, filtered by person and action through a GET form; other roles get
 * the 403 page (forbidden.tsx) and have no Activity link. Times are shown in Asia/Kolkata.
 */
export default async function ActivityPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/activity">) {
  const ctx = await getPageCtx((await params).orgSlug);
  if (!roleAllows(ctx.role, "audit.view")) forbidden();
  const search = await searchParams;
  const result = await loadActivity(ctx, search);
  const base = `/o/${ctx.orgSlug}/activity`;

  const intro = (
    <>
      <PageHeader
        title="Activity"
        subtitle={
          <>Who changed what in {ctx.orgName}, newest first. Times are India Standard Time (IST).</>
        }
      />
    </>
  );

  if (!result.ok) {
    const messages = Object.values(result.error.fieldErrors).flat();
    return (
      <div className="max-w-6xl">
        {intro}
        <section
          aria-labelledby="activity-error"
          className="mt-8 max-w-3xl rounded-panel border border-destructive/40 bg-destructive/10 p-4"
        >
          <h2 id="activity-error" className="font-semibold">
            These filters can&apos;t be used
          </h2>
          <ul className="mt-2 list-disc pl-5 text-sm">
            {[...new Set(messages)].map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
          <Link href={base} className={`${LINK_CLASS} mt-2`}>
            Show all activity
          </Link>
        </section>
      </div>
    );
  }

  const { entries, actors, page, hasPrevious, hasNext } = result.data;
  const actor = text(search.actor);
  const action = text(search.action);
  const filtered = Boolean(actor || action);

  return (
    <div className="max-w-6xl">
      {intro}
      <form
        method="get"
        action={base}
        aria-label="Filter activity"
        className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-end"
      >
        <div className="grid gap-2">
          <Label htmlFor="activity-actor">Person</Label>
          <select id="activity-actor" name="actor" defaultValue={actor} className={SELECT_CLASS}>
            <option value="">Everyone</option>
            {actors.map((option) => (
              <option key={option.userId} value={option.userId}>
                {option.name} ({option.email})
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="activity-action">Action</Label>
          <select id="activity-action" name="action" defaultValue={action} className={SELECT_CLASS}>
            <option value="">All actions</option>
            {Object.entries(AUDIT_ACTIONS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-4 sm:col-span-2 lg:col-span-1">
          <Button type="submit">Apply filters</Button>
          {filtered ? (
            <Link href={base} className={LINK_CLASS}>
              Clear filters
            </Link>
          ) : null}
        </div>
      </form>

      {entries.length === 0 ? (
        <div className="mt-8 max-w-3xl rounded-panel border border-dashed p-6">
          <h2 className="font-semibold">
            {page > 1
              ? "No entries on this page"
              : filtered
                ? "No entries match these filters"
                : "No activity yet"}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {page > 1 || filtered
              ? "Try the first page or other filters."
              : "Changes to your organisation, such as invitations and role changes, will be listed here."}
          </p>
          {page > 1 || filtered ? (
            <Link
              href={page > 1 ? pageHref(base, search, 1) : base}
              className={`${LINK_CLASS} mt-2`}
            >
              {page > 1 ? "Go to the first page" : "Clear filters"}
            </Link>
          ) : null}
        </div>
      ) : (
        <Entries entries={entries} />
      )}

      {hasPrevious || hasNext ? (
        <nav aria-label="Pages" className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2">
          {hasPrevious ? (
            <Link href={pageHref(base, search, page - 1)} className={LINK_CLASS}>
              Newer entries
            </Link>
          ) : null}
          <span className="text-sm text-muted-foreground">Page {page}</span>
          {hasNext ? (
            <Link href={pageHref(base, search, page + 1)} className={LINK_CLASS}>
              Older entries
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
