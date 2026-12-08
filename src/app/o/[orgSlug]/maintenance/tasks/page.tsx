import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MaintenanceTabs } from "@/components/maintenance/tabs";
import { TaskButtons } from "@/components/maintenance/task-buttons";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { UnusableFilters } from "@/components/unusable-filters";
import { unusableFilters, unusablePage } from "@/lib/list-filters";
import { TASK_STATUSES, TASK_STATUS_LABELS } from "@/lib/maintenance";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listProperties } from "@/server/inventory";
import { listTasks } from "@/server/maintenance";
import { orNotFound } from "../../properties/page-guard";
import { updateTaskAction } from "../actions";

/** An accountant (and a resident) has no `task.view`: the page does not exist for them. */
async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "task.view")) notFound();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/maintenance/tasks">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Tasks" };
}

const SELECT_CLASS =
  "h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring md:text-sm dark:bg-input/30";
const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");

/**
 * Staff tasks (F14.1): by due date, overdue first (labelled in words); a triage role sees the
 * tasks of their properties and can cancel them, an assignee marks theirs done.
 */
export default async function TasksPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/maintenance/tasks">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const triage = roleAllows(ctx.role, "task.manage") && ctx.role !== "maintenance";
  const statusValue = text(query.status);
  const pageNumber = Number(text(query.page));
  const { properties } = await listProperties(ctx);
  const list = await orNotFound(
    listTasks(ctx, {
      status:
        statusValue === "all" ? "all" : TASK_STATUSES.find((status) => status === statusValue),
      propertyId: properties.find((p) => p.id === text(query.property))?.id,
      page: Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : undefined,
    }),
  );
  const base = `/o/${ctx.orgSlug}/maintenance`;
  const lastPage = Math.max(1, Math.ceil(list.total / list.pageSize));
  const unusable = [
    ...unusableFilters([
      { label: "Status", value: statusValue, allowed: ["all", ...TASK_STATUSES] },
      { label: "Property", value: text(query.property), allowed: properties.map((p) => p.id) },
    ]),
    ...(unusablePage(text(query.page)) ? ["Page"] : []),
  ];
  const pageHref = (page: number) => {
    const next = new URLSearchParams();
    if (statusValue) next.set("status", statusValue);
    if (text(query.property)) next.set("property", text(query.property));
    if (page > 1) next.set("page", String(page));
    const qs = next.toString();
    return qs ? `${base}/tasks?${qs}` : `${base}/tasks`;
  };

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-3xl font-semibold tracking-tight">Tasks</h1>
          <p className="mt-2 text-muted-foreground">
            {triage ? "Work handed out to your team." : "The tasks assigned to you."}
          </p>
        </div>
        {triage ? (
          <Link href={`${base}/tasks/new`} className={buttonVariants()}>
            New task
          </Link>
        ) : null}
      </div>

      <MaintenanceTabs base={base} current="tasks" showQueue={triage} showTasks />

      <UnusableFilters labels={unusable} href={`${base}/tasks`} linkLabel="Show all tasks" />

      <form method="get" className="mt-8 grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <div className="flex flex-col gap-2">
          <Label htmlFor="status">Status</Label>
          <select id="status" name="status" defaultValue={statusValue} className={SELECT_CLASS}>
            <option value="">Open</option>
            {TASK_STATUSES.filter((status) => status !== "open").map((status) => (
              <option key={status} value={status}>
                {TASK_STATUS_LABELS[status]}
              </option>
            ))}
            <option value="all">All</option>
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
        <Button type="submit" variant="secondary">
          Apply
        </Button>
      </form>

      {list.tasks.length === 0 ? (
        <section className="mt-10 rounded-lg border border-dashed p-8 text-center">
          <h2 className="font-heading text-xl font-semibold">No tasks</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {triage
              ? "Create a task to hand out a piece of work."
              : "Tasks assigned to you appear here."}
          </p>
        </section>
      ) : (
        <div className="relative mt-8 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                {["Task", "Property", "Assigned to", "Due", "Status", ""].map((heading, index) => (
                  <th key={index} scope="col" className="py-2 pr-4 font-medium">
                    {heading || <span className="sr-only">Actions</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.tasks.map((task) => (
                <tr key={task.id} className="border-b align-top">
                  <td className="py-3 pr-4">
                    <span className="font-medium break-words">{task.title}</span>
                    {task.details ? (
                      <span className="block text-muted-foreground">{task.details}</span>
                    ) : null}
                    {task.ticketId ? (
                      <Link href={`${base}/${task.ticketId}`} className={LINK_CLASS}>
                        Ticket: {task.ticketTitle}
                      </Link>
                    ) : null}
                  </td>
                  <td className="py-3 pr-4">{task.propertyName}</td>
                  <td className="py-3 pr-4">
                    {task.assigneeName}
                    {task.assigneeInactive ? (
                      <span className="block font-medium text-destructive">
                        Assignee no longer active
                      </span>
                    ) : null}
                  </td>
                  <td className="py-3 pr-4 whitespace-nowrap">
                    {task.dueOn}
                    {task.overdue ? (
                      <span className="block font-medium text-destructive">Overdue</span>
                    ) : null}
                  </td>
                  <td className="py-3 pr-4">{TASK_STATUS_LABELS[task.status]}</td>
                  <td className="py-3">
                    {task.status === "open" ? (
                      <TaskButtons
                        orgSlug={ctx.orgSlug}
                        taskId={task.id}
                        canDone
                        canCancel={triage}
                        update={updateTaskAction}
                      />
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {lastPage > 1 ? (
        <nav aria-label="Pages" className="mt-6 flex items-center gap-4 text-sm">
          {list.page > 1 ? (
            <Link href={pageHref(list.page - 1)} className={LINK_CLASS}>
              Previous
            </Link>
          ) : null}
          <span className="text-muted-foreground">
            Page {list.page} of {lastPage} · {list.total} tasks
          </span>
          {list.page < lastPage ? (
            <Link href={pageHref(list.page + 1)} className={LINK_CLASS}>
              Next
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
