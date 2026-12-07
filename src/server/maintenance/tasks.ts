import "server-only";
import { and, asc, count, eq, inArray, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { TASK_STATUSES } from "@/lib/maintenance";
import { propertyDate } from "@/lib/dates";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { memberships, properties, tasks, tickets, user } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type Access, type AuthzCtx } from "../identity/authorize";
import { assertPropertyWritable } from "../inventory/common";
import { loadEligibleMember, TASK_ASSIGNEE_ROLES } from "./assignees";
import {
  clockOf,
  forbidden,
  idempotencyKeyField,
  idField,
  loadTicket,
  notFound,
  pageSizeOf,
  uniqueViolation,
  UUID,
  type MaintenanceDeps,
} from "./common";

/*
 * Staff tasks (F14.1, spec maintenance): triage roles hand out work, the assignee marks it
 * done. Reads need `task.view`, writes `task.manage`; both are ◐ for maintenance (assigned), and
 * a resident holds neither (`FORBIDDEN`). A task is never deleted. Overdue is computed from the
 * Clock in the property's time zone, never stored.
 */

export type TaskRecord = typeof tasks.$inferSelect;

const blankToNull = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? null : value;

/** `YYYY-MM-DD` that is a real calendar date. */
const dueOnField = z
  .string({ error: "Choose a due date." })
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a due date.")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, "Choose a real date.");

const titleField = z
  .string({ error: "Enter a title." })
  .trim()
  .min(1, "Enter a title.")
  .max(120, "Use at most 120 characters.");
const detailsField = z.preprocess(
  blankToNull,
  z.string().trim().max(1000, "Use at most 1,000 characters.").nullable().default(null),
);

export const createTaskSchema = z.strictObject({
  propertyId: idField,
  title: titleField,
  details: detailsField,
  assigneeMembershipId: idField,
  dueOn: dueOnField,
  ticketId: z.preprocess(blankToNull, idField.nullable().default(null)),
  idempotencyKey: idempotencyKeyField,
});

export const updateTaskSchema = z.discriminatedUnion("action", [
  z.strictObject({ taskId: idField, action: z.literal("done") }),
  z.strictObject({ taskId: idField, action: z.literal("cancel") }),
  z.strictObject({
    taskId: idField,
    action: z.literal("edit"),
    title: titleField.optional(),
    details: z.preprocess(blankToNull, z.string().trim().max(1000).nullable()).optional(),
    assigneeMembershipId: idField.optional(),
    dueOn: dueOnField.optional(),
  }),
]);

function snapshotOf(row: TaskRecord) {
  // States and ids only: never the title or details (N6).
  return {
    status: row.status,
    propertyId: row.propertyId,
    assigneeMembershipId: row.assigneeMembershipId,
    ticketId: row.ticketId,
    dueOn: row.dueOn,
  };
}

export interface CreatedTask {
  taskId: string;
  /** False when a retry with the same key returned the first task. */
  created: boolean;
}

/**
 * `createTask` (`task.manage`, triage roles, AC12): a task for an active owner, admin, warden
 * or maintenance member whose scope covers the property (`ASSIGNEE_NOT_ELIGIBLE` otherwise), due
 * on a calendar date, optionally linked to a ticket of the same property (`VALIDATION_FAILED`
 * for another property's). An archived property takes no new tasks. The `idempotencyKey` makes a
 * retry return the first task.
 */
export async function createTask(
  ctx: AuthzCtx,
  rawInput: z.input<typeof createTaskSchema>,
  deps: MaintenanceDeps = {},
): Promise<CreatedTask> {
  const input = createTaskSchema.parse(rawInput);
  if (authorize(ctx, "task.manage") !== "all") throw forbidden();
  const database = deps.database ?? db();

  const existing = (tx: Transaction) =>
    tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.orgId, ctx.orgId),
          eq(tasks.idempotencyKey, input.idempotencyKey),
          eq(tasks.createdByUserId, ctx.userId),
        ),
      );

  try {
    return await withTenant(
      ctx,
      async (tx) => {
        const [first] = await existing(tx);
        if (first) return { taskId: first.id, created: false };

        if (!UUID.test(input.propertyId)) throw notFound();
        const property = await assertPropertyWritable(tx, ctx, "property.view", input.propertyId);
        const assignee = await loadEligibleMember(
          tx,
          ctx.orgId,
          input.assigneeMembershipId,
          property.id,
          TASK_ASSIGNEE_ROLES,
        );
        if (input.ticketId) {
          const { ticket } = await loadTicket(tx, ctx, "ticket.view", input.ticketId);
          if (ticket.propertyId !== property.id) {
            throw new AppError("VALIDATION_FAILED", "Choose a ticket of this property.", {
              ticketId: ["Choose a ticket of this property."],
            });
          }
        }
        const [row] = await tx
          .insert(tasks)
          .values({
            orgId: ctx.orgId,
            propertyId: property.id,
            title: input.title,
            details: input.details,
            assigneeMembershipId: assignee.membershipId,
            dueOn: input.dueOn,
            ticketId: input.ticketId,
            createdByUserId: ctx.userId,
            idempotencyKey: input.idempotencyKey,
          })
          .returning();
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "task.created",
          entity: { type: "task", id: row!.id },
          propertyId: row!.propertyId,
          after: snapshotOf(row!),
        });
        return { taskId: row!.id, created: true };
      },
      database,
    );
  } catch (error) {
    if (uniqueViolation(error) === "tasks_org_idempotency_key") {
      const [first] = await withTenant(ctx, (tx) => existing(tx), database);
      if (first) return { taskId: first.id, created: false };
      throw new AppError("CONFLICT", "That request was already used. Reload and try again.");
    }
    throw error;
  }
}

/** A task of the caller's organisation, visible to them (maintenance: only their own). */
async function loadTask(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: "task.view" | "task.manage",
  taskId: string,
  lock?: "update",
): Promise<{ task: TaskRecord; access: Access }> {
  authorize(ctx, permission);
  if (!UUID.test(taskId)) throw notFound();
  const query = tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, ctx.orgId)));
  const [task] = lock ? await query.for(lock) : await query;
  if (!task) throw notFound();
  const access = authorize(ctx, permission, {
    orgId: ctx.orgId,
    propertyId: task.propertyId,
    assigneeMembershipId: task.assigneeMembershipId,
  });
  return { task, access };
}

export interface TaskChange {
  taskId: string;
  status: TaskRecord["status"];
  changed: boolean;
}

/**
 * `updateTask` (`task.manage`, AC12): the assignee marks an open task `done`; triage roles also
 * edit (title, details, due date), reassign (to an eligible member) and cancel it. Anything
 * else from the assignee is `FORBIDDEN`; a task that is no longer open is `INVALID_TRANSITION`
 * (repeating `done` or `cancel` on a task already there changes nothing). Another member's
 * task is `NOT_FOUND` for maintenance.
 */
export async function updateTask(
  ctx: AuthzCtx,
  rawInput: z.input<typeof updateTaskSchema>,
  deps: MaintenanceDeps = {},
): Promise<TaskChange> {
  const input = updateTaskSchema.parse(rawInput);
  const triage = authorize(ctx, "task.manage") === "all";
  if (!triage && input.action !== "done") throw forbidden();
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      const { task } = await loadTask(tx, ctx, "task.manage", input.taskId, "update");
      const unchanged = { taskId: task.id, status: task.status, changed: false };
      const target =
        input.action === "done" ? "done" : input.action === "cancel" ? "cancelled" : null;
      if (target !== null && task.status === target) return unchanged;
      if (task.status !== "open") {
        throw new AppError(
          "INVALID_TRANSITION",
          `A task that is ${task.status === "done" ? "done" : "cancelled"} can't be changed.`,
        );
      }

      const set: Partial<typeof tasks.$inferInsert> = { updatedAt: now };
      if (input.action === "done") {
        set.status = "done";
        set.completedAt = now;
      } else if (input.action === "cancel") {
        set.status = "cancelled";
      } else {
        if (input.title !== undefined) set.title = input.title;
        if (input.details !== undefined) set.details = input.details;
        if (input.dueOn !== undefined) set.dueOn = input.dueOn;
        if (input.assigneeMembershipId !== undefined) {
          const member = await loadEligibleMember(
            tx,
            ctx.orgId,
            input.assigneeMembershipId,
            task.propertyId,
            TASK_ASSIGNEE_ROLES,
          );
          set.assigneeMembershipId = member.membershipId;
        }
        if (Object.keys(set).length === 1) return unchanged;
      }
      const [after] = await tx
        .update(tasks)
        .set(set)
        .where(and(eq(tasks.id, task.id), eq(tasks.orgId, ctx.orgId)))
        .returning();
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "task.updated",
        entity: { type: "task", id: task.id },
        propertyId: task.propertyId,
        before: snapshotOf(task),
        after: snapshotOf(after!),
      });
      return { taskId: task.id, status: after!.status, changed: true };
    },
    deps.database ?? db(),
  );
}

export const listTasksSchema = z.strictObject({
  /** Default `open`. */
  status: z.enum([...TASK_STATUSES, "all"], { error: "Choose a status." }).optional(),
  propertyId: z.uuid({ error: "Choose a property." }).optional(),
  assignee: z.uuid({ error: "Choose an assignee." }).optional(),
  page: z.number().int().min(1).max(100_000).optional(),
});

export interface TaskSummary {
  id: string;
  title: string;
  details: string | null;
  propertyId: string;
  propertyName: string;
  assigneeMembershipId: string;
  assigneeName: string;
  assigneeInactive: boolean;
  dueOn: string;
  status: TaskRecord["status"];
  /** Open and due before today in the property's time zone. */
  overdue: boolean;
  /** Only for roles that see every ticket; a maintenance member gets null. */
  ticketId: string | null;
  ticketTitle: string | null;
}

export interface TaskPage {
  tasks: TaskSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * `listTasks` (`task.view`, AC12, AC8): by due date, earliest (overdue) first; paged. Triage
 * roles see the tasks of their property scope, a maintenance member only their own.
 */
export async function listTasks(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listTasksSchema> = {},
  deps: MaintenanceDeps = {},
): Promise<TaskPage> {
  const access = authorize(ctx, "task.view");
  const input = listTasksSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  const status = input.status ?? "open";
  const now = clockOf(deps).now();

  const conditions: (SQL | undefined)[] = [eq(tasks.orgId, ctx.orgId)];
  if (ctx.propertyScope !== "all") {
    conditions.push(
      ctx.propertyScope.length === 0
        ? sql`false`
        : inArray(tasks.propertyId, [...ctx.propertyScope]),
    );
  }
  if (access === "own") conditions.push(eq(tasks.assigneeMembershipId, ctx.membershipId));
  if (status !== "all") conditions.push(eq(tasks.status, status));
  if (input.propertyId) conditions.push(eq(tasks.propertyId, input.propertyId));
  if (input.assignee) conditions.push(eq(tasks.assigneeMembershipId, input.assignee));
  const where = and(...conditions);

  const assigneeMembership = alias(memberships, "assignee_membership");
  const assigneeUser = alias(user, "assignee_user");

  return withTenant(
    ctx,
    async (tx) => {
      const [counted] = await tx.select({ total: count() }).from(tasks).where(where);
      const rows = await tx
        .select({
          id: tasks.id,
          title: tasks.title,
          details: tasks.details,
          propertyId: tasks.propertyId,
          propertyName: properties.name,
          timezone: properties.timezone,
          assigneeMembershipId: tasks.assigneeMembershipId,
          assigneeName: assigneeUser.name,
          assigneeStatus: assigneeMembership.status,
          dueOn: tasks.dueOn,
          status: tasks.status,
          ticketId: tasks.ticketId,
          ticketTitle: tickets.title,
        })
        .from(tasks)
        .innerJoin(
          properties,
          and(eq(properties.id, tasks.propertyId), eq(properties.orgId, tasks.orgId)),
        )
        .innerJoin(
          assigneeMembership,
          and(
            eq(assigneeMembership.id, tasks.assigneeMembershipId),
            eq(assigneeMembership.orgId, tasks.orgId),
          ),
        )
        .innerJoin(assigneeUser, eq(assigneeUser.id, assigneeMembership.userId))
        .leftJoin(tickets, and(eq(tickets.id, tasks.ticketId), eq(tickets.orgId, tasks.orgId)))
        .where(where)
        .orderBy(asc(tasks.dueOn), asc(tasks.createdAt), asc(tasks.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return {
        tasks: rows.map(({ timezone, assigneeStatus, ticketId, ticketTitle, ...row }) => ({
          ...row,
          assigneeInactive: assigneeStatus !== "active",
          overdue: row.status === "open" && row.dueOn < propertyDate(now, timezone),
          ticketId: access === "all" ? ticketId : null,
          ticketTitle: access === "all" ? ticketTitle : null,
        })),
        total: counted?.total ?? 0,
        page,
        pageSize,
      };
    },
    deps.database ?? db(),
  );
}

/** Whether a task is overdue now (open, due before today in the property's time zone). */
export function isOverdue(
  task: { status: TaskRecord["status"]; dueOn: string },
  timezone: string,
  now: Date,
): boolean {
  return task.status === "open" && task.dueOn < propertyDate(now, timezone);
}
