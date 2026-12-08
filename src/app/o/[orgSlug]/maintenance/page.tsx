import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PriorityBadge, StatusBadge } from "@/components/maintenance/badges";
import { MaintenanceTabs } from "@/components/maintenance/tabs";
import { TaskButtons } from "@/components/maintenance/task-buttons";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { UnusableFilters } from "@/components/unusable-filters";
import { unusableFilters, unusablePage } from "@/lib/list-filters";
import {
  ageLabel,
  TICKET_CATEGORIES,
  TICKET_CATEGORY_LABELS,
  TICKET_PRIORITIES,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUSES,
  TICKET_STATUS_LABELS,
  TICKET_TEAM_LABELS,
} from "@/lib/maintenance";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listProperties } from "@/server/inventory";
import { listTasks, listTickets } from "@/server/maintenance";
import { orNotFound } from "../properties/page-guard";
import { updateTaskAction } from "./actions";

/** An accountant has no `ticket.view`: the section does not exist for them (AC13). */
async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "ticket.view")) notFound();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/maintenance">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Maintenance" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";
const SELECT_CLASS =
  "h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring md:text-sm dark:bg-input/30";

type SearchParams = Record<string, string | string[] | undefined>;
const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
const oneOf = <T extends string>(value: string, list: readonly T[]): T | undefined =>
  list.find((item) => item === value);
const FILTER_KEYS = ["view", "status", "priority", "category", "property", "assignee"];

function pageHref(base: string, params: SearchParams, page: number): string {
  const next = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = text(params[key]);
    if (value) next.set(key, value);
  }
  if (page > 1) next.set("page", String(page));
  const query = next.toString();
  return query ? `${base}?${query}` : base;
}

/**
 * The maintenance queue (F12.1): emergency first, then high, normal, low, oldest first within
 * a priority; filters live in the URL, 20 to a page. A maintenance member sees only the tickets
 * assigned to them. Plain GET links, so it works without JavaScript.
 */
export default async function MaintenancePage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/maintenance">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const pageNumber = Number(text(query.page));
  const statusValue = text(query.status);
  const { properties } = await listProperties(ctx);
  // Wardens (and other triage roles) get a "My work" tab; maintenance always sees their own.
  const triage = roleAllows(ctx.role, "ticket.manage") && ctx.role !== "maintenance";
  const mine = ctx.role === "maintenance" || (triage && text(query.view) === "mine");
  const list = await orNotFound(
    listTickets(ctx, {
      status: statusValue === "all" ? "all" : oneOf(statusValue, TICKET_STATUSES),
      priority: oneOf(text(query.priority), TICKET_PRIORITIES),
      category: oneOf(text(query.category), TICKET_CATEGORIES),
      propertyId: properties.find((p) => p.id === text(query.property))?.id,
      assignee: mine
        ? ctx.membershipId
        : text(query.assignee) === "unassigned"
          ? "unassigned"
          : undefined,
      page: Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : undefined,
    }),
  );
  // "My work" also lists the member's open tasks, earliest due date (overdue) first.
  const myTasks = mine
    ? (await orNotFound(listTasks(ctx, triage ? { assignee: ctx.membershipId } : {}))).tasks
    : [];
  const canTriage = triage && !mine;
  const base = `/o/${ctx.orgSlug}/maintenance`;
  const filtered = FILTER_KEYS.some((key) => text(query[key]));
  const lastPage = Math.max(1, Math.ceil(list.total / list.pageSize));
  const unusable = [
    ...unusableFilters([
      { label: "Status", value: statusValue, allowed: ["all", ...TICKET_STATUSES] },
      { label: "Priority", value: text(query.priority), allowed: TICKET_PRIORITIES },
      { label: "Category", value: text(query.category), allowed: TICKET_CATEGORIES },
      { label: "Property", value: text(query.property), allowed: properties.map((p) => p.id) },
      { label: "Assignee", value: text(query.assignee), allowed: ["unassigned"] },
    ]),
    ...(unusablePage(text(query.page)) ? ["Page"] : []),
  ];
  const now = new Date();

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-3xl font-semibold tracking-tight">
            {ctx.role === "maintenance" ? "My work" : "Maintenance"}
          </h1>
          <p className="mt-2 text-muted-foreground">
            {mine
              ? "The tickets assigned to you, emergencies first."
              : `Repair tickets of ${ctx.orgName}, emergencies first.`}
          </p>
        </div>
        {roleAllows(ctx.role, "ticket.manage") ? (
          <Link href={`${base}/new`} className={buttonVariants()}>
            Raise ticket
          </Link>
        ) : null}
      </div>

      <MaintenanceTabs
        base={base}
        current={mine ? "mine" : "queue"}
        showQueue={triage}
        showTasks={triage && roleAllows(ctx.role, "task.view")}
      />

      <UnusableFilters
        labels={unusable}
        href={mine && triage ? `${base}?view=mine` : base}
        linkLabel="Show all tickets"
      />

      <form
        method="get"
        className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-[repeat(4,1fr)_auto] lg:items-end"
      >
        {mine && triage ? <input type="hidden" name="view" value="mine" /> : null}
        <div className="flex flex-col gap-2">
          <Label htmlFor="status">Status</Label>
          <select id="status" name="status" defaultValue={statusValue} className={SELECT_CLASS}>
            <option value="">Not closed</option>
            {TICKET_STATUSES.map((status) => (
              <option key={status} value={status}>
                {TICKET_STATUS_LABELS[status]}
              </option>
            ))}
            <option value="all">All</option>
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="priority">Priority</Label>
          <select
            id="priority"
            name="priority"
            defaultValue={text(query.priority)}
            className={SELECT_CLASS}
          >
            <option value="">Any</option>
            {TICKET_PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>
                {TICKET_PRIORITY_LABELS[priority]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="category">Category</Label>
          <select
            id="category"
            name="category"
            defaultValue={text(query.category)}
            className={SELECT_CLASS}
          >
            <option value="">Any</option>
            {TICKET_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {TICKET_CATEGORY_LABELS[category]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="property">Property</Label>
          <select
            id="property"
            name="property"
            defaultValue={text(query.property)}
            className={SELECT_CLASS}
          >
            <option value="">All properties</option>
            {properties.map((property) => (
              <option key={property.id} value={property.id}>
                {property.name}
              </option>
            ))}
          </select>
        </div>
        {canTriage ? (
          <div className="flex flex-col gap-2">
            <Label htmlFor="assignee">Assignee</Label>
            <select
              id="assignee"
              name="assignee"
              defaultValue={text(query.assignee)}
              className={SELECT_CLASS}
            >
              <option value="">Anyone</option>
              <option value="unassigned">Unassigned</option>
            </select>
          </div>
        ) : null}
        <Button type="submit" variant="secondary">
          Apply
        </Button>
      </form>

      {list.tickets.length === 0 ? (
        <section className="mt-10 rounded-lg border border-dashed p-8 text-center">
          <h2 className="font-heading text-xl font-semibold">
            {filtered ? "No tickets match" : "No open tickets"}
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {filtered
              ? "Try different filters or clear them."
              : ctx.role === "maintenance"
                ? "Tickets assigned to you appear here."
                : "Raise a ticket when something needs repairing."}
          </p>
          {filtered ? (
            <Link href={base} className={`${buttonVariants({ variant: "secondary" })} mt-5`}>
              Clear filters
            </Link>
          ) : roleAllows(ctx.role, "ticket.manage") ? (
            <Link href={`${base}/new`} className={`${buttonVariants()} mt-5`}>
              Raise ticket
            </Link>
          ) : null}
        </section>
      ) : (
        <div className="relative mt-8 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                {["Ticket", "Category", "Priority", "Status", "Where", "Age", "Assigned to"].map(
                  (heading) => (
                    <th key={heading} scope="col" className="py-2 pr-4 font-medium">
                      {heading}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {list.tickets.map((ticket) => (
                <tr key={ticket.id} className="border-b align-top">
                  <td className="py-3 pr-4">
                    <Link href={`${base}/${ticket.id}`} className={LINK_CLASS}>
                      {ticket.title}
                    </Link>
                  </td>
                  <td className="py-3 pr-4">{TICKET_CATEGORY_LABELS[ticket.category]}</td>
                  <td className="py-3 pr-4">
                    <PriorityBadge priority={ticket.priority} />
                  </td>
                  <td className="py-3 pr-4">
                    <StatusBadge status={ticket.status} />
                  </td>
                  <td className="py-3 pr-4">
                    {ticket.propertyName}
                    {ticket.roomNumber ? ` · Room ${ticket.roomNumber}` : ""}
                    {ticket.bedCode ? ` · ${ticket.bedCode}` : ""}
                    {ticket.locationNote ? (
                      <span className="block text-muted-foreground">{ticket.locationNote}</span>
                    ) : null}
                  </td>
                  <td className="py-3 pr-4 whitespace-nowrap">{ageLabel(ticket.createdAt, now)}</td>
                  <td className="py-3">
                    {ticket.assigneeName ? (
                      <>
                        {ticket.assigneeName}
                        {ticket.team ? (
                          <span className="block text-muted-foreground">
                            {TICKET_TEAM_LABELS[ticket.team]}
                          </span>
                        ) : null}
                        {ticket.assigneeInactive ? (
                          <span className="block font-medium text-destructive">
                            Assignee no longer active
                          </span>
                        ) : null}
                      </>
                    ) : (
                      <span className="text-muted-foreground">Not yet assigned</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {mine ? (
        <section aria-labelledby="my-tasks" className="mt-12">
          <h2 id="my-tasks" className="font-heading text-xl font-semibold">
            My tasks
          </h2>
          {myTasks.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">No open tasks assigned to you.</p>
          ) : (
            <ul className="mt-4 flex flex-col gap-3">
              {myTasks.map((task) => (
                <li key={task.id} className="rounded-lg border bg-card p-4 text-sm">
                  <p className="font-medium break-words">{task.title}</p>
                  <p className="text-muted-foreground">
                    {task.propertyName} · Due {task.dueOn}
                    {task.overdue ? (
                      <span className="font-medium text-destructive"> · Overdue</span>
                    ) : null}
                  </p>
                  {task.details ? <p className="mt-1 break-words">{task.details}</p> : null}
                  <div className="mt-2">
                    <TaskButtons
                      orgSlug={ctx.orgSlug}
                      taskId={task.id}
                      canDone
                      canCancel={false}
                      update={updateTaskAction}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {lastPage > 1 ? (
        <nav aria-label="Pages" className="mt-6 flex items-center gap-4 text-sm">
          {list.page > 1 ? (
            <Link href={pageHref(base, query, list.page - 1)} className={LINK_CLASS}>
              Previous
            </Link>
          ) : null}
          <span className="text-muted-foreground">
            Page {list.page} of {lastPage} · {list.total} tickets
          </span>
          {list.page < lastPage ? (
            <Link href={pageHref(base, query, list.page + 1)} className={LINK_CLASS}>
              Next
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
