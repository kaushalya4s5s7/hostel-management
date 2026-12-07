import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  CLOSE_REASON_LABELS,
  CLOSE_REASONS,
  TICKET_PRIORITIES,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUSES,
  TICKET_STATUS_LABELS,
  TICKET_TEAM_LABELS,
  type TicketEventType,
  type TicketStatus,
} from "@/lib/maintenance";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { ticketEvents, tickets } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { loadEligibleMember, TICKET_ASSIGNEE_ROLES } from "./assignees";
import { kickEmergencyMail, routeEmergency } from "./emergency";
import { notifyTicketChange } from "./notifications";
import {
  clockOf,
  forbidden,
  idField,
  insertEvent,
  loadTicket,
  reopenDays,
  requireTriage,
  snapshotOf,
  type LoadedTicket,
  type MaintenanceDeps,
  type TicketRecord,
} from "./common";

/*
 * The ticket workflow (F12.1, spec maintenance "status timeline and allowed transitions"):
 * assign, priority, start, resolve, close, confirm and reopen. One transition table drives
 * every status action. Every action locks the ticket row (`FOR UPDATE`) first, checks the
 * `fromStatus` the screen showed, then writes the new status, one timeline event and one audit
 * row in the same transaction. A retry of the action that just succeeded (same actor, same
 * from → to as the latest status event) returns the ticket unchanged, with nothing written.
 */

type StepName = "assign" | "start" | "resolve" | "close" | "confirm" | "reopen";

interface Step {
  from: readonly TicketStatus[];
  to: TicketStatus;
  event: Extract<TicketEventType, "assigned" | "started" | "resolved" | "closed" | "reopened">;
  audit: "ticket.assigned" | "ticket.status_changed" | "ticket.reopened";
}

/** The spec's table: which statuses each action leaves, where it goes and what it records. */
export const TRANSITIONS: Readonly<Record<StepName, Step>> = {
  assign: {
    from: ["open", "reopened", "assigned", "in_progress"],
    to: "assigned",
    event: "assigned",
    audit: "ticket.assigned",
  },
  start: {
    from: ["assigned", "reopened"],
    to: "in_progress",
    event: "started",
    audit: "ticket.status_changed",
  },
  resolve: {
    from: ["assigned", "in_progress", "reopened"],
    to: "resolved",
    event: "resolved",
    audit: "ticket.status_changed",
  },
  close: {
    from: ["open", "assigned", "in_progress", "reopened", "resolved"],
    to: "closed",
    event: "closed",
    audit: "ticket.status_changed",
  },
  confirm: {
    from: ["resolved"],
    to: "closed",
    event: "closed",
    audit: "ticket.status_changed",
  },
  reopen: {
    from: ["resolved", "closed"],
    to: "reopened",
    event: "reopened",
    audit: "ticket.reopened",
  },
};

/** The events that notify somebody (communications): the fixed-sentence in-app notices. */
const NOTIFIED: Partial<Record<string, "assign" | "resolve" | "close" | "reopen">> = {
  assigned: "assign",
  resolved: "resolve",
  closed: "close",
  reopened: "reopen",
};

const STATUS_EVENTS: TicketEventType[] = [
  "created",
  "assigned",
  "started",
  "resolved",
  "closed",
  "reopened",
];

export const NOTE_MAX = 1000;
export const REOPEN_REASON_MAX = 1000;

const STALE_MESSAGE = "This ticket changed meanwhile. Reload to see its current state.";

const fromStatusField = z.enum(TICKET_STATUSES, { error: "Reload the page and try again." });
const requiredNote = (message: string) =>
  z
    .string({ error: message })
    .trim()
    .min(1, message)
    .max(NOTE_MAX, `Use at most ${NOTE_MAX} characters.`);
const optionalNote = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().max(NOTE_MAX, `Use at most ${NOTE_MAX} characters.`).optional(),
);

export const assignTicketSchema = z.strictObject({
  ticketId: idField,
  assigneeMembershipId: idField,
  fromStatus: fromStatusField,
});
export const setTicketPrioritySchema = z.strictObject({
  ticketId: idField,
  priority: z.enum(TICKET_PRIORITIES, { error: "Choose a priority." }),
});
export const updateTicketStatusSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ticketId: idField,
    fromStatus: fromStatusField,
    action: z.literal("start"),
    note: optionalNote,
  }),
  z.strictObject({
    ticketId: idField,
    fromStatus: fromStatusField,
    action: z.literal("resolve"),
    note: requiredNote("Say how it was resolved."),
  }),
]);
export const closeTicketSchema = z.strictObject({
  ticketId: idField,
  fromStatus: fromStatusField,
  /** Required unless the ticket is resolved (closing a resolved ticket confirms it). */
  reason: z.enum(CLOSE_REASONS, { error: "Choose why it is closed." }).optional(),
  note: optionalNote,
});
export const confirmResolutionSchema = z.strictObject({
  ticketId: idField,
  fromStatus: fromStatusField,
  note: optionalNote,
});
export const reopenTicketSchema = z.strictObject({
  ticketId: idField,
  fromStatus: fromStatusField,
  reason: requiredNote("Say why it is being reopened."),
});

export interface TicketChange {
  ticketId: string;
  status: TicketStatus;
  /** False when a retry (or a no-op) returned the ticket unchanged. */
  changed: boolean;
}

type Who = "triage" | "assignee" | "resident";

/** The caller's side of the ◐ cells: the permission check first (accountant → `FORBIDDEN`). */
function whoIs(ctx: AuthzCtx): Who {
  const access = authorize(ctx, "ticket.manage");
  if (access === "all") return "triage";
  return ctx.role === "resident" ? "resident" : "assignee";
}

function stale(): AppError {
  return new AppError("INVALID_TRANSITION", STALE_MESSAGE);
}

function invalid(ticket: TicketRecord, doing: string): AppError {
  return new AppError(
    "INVALID_TRANSITION",
    `A ticket that is ${TICKET_STATUS_LABELS[ticket.status].toLowerCase()} can't be ${doing}.`,
  );
}

/** The newest status event of the ticket (priority and routing entries don't count). */
async function latestStatusEvent(tx: Transaction, ctx: AuthzCtx, ticketId: string) {
  const [event] = await tx
    .select({
      type: ticketEvents.type,
      fromStatus: ticketEvents.fromStatus,
      toStatus: ticketEvents.toStatus,
      actorUserId: ticketEvents.actorUserId,
    })
    .from(ticketEvents)
    .where(
      and(
        eq(ticketEvents.ticketId, ticketId),
        eq(ticketEvents.orgId, ctx.orgId),
        inArray(ticketEvents.type, STATUS_EVENTS),
      ),
    )
    .orderBy(desc(ticketEvents.id))
    .limit(1);
  return event;
}

/**
 * Whether the request is a retry of the action that just succeeded: the ticket has moved from
 * `fromStatus` to its current status through this step's event, by this caller, and nothing
 * else changed the status since.
 */
async function isRetry(
  tx: Transaction,
  ctx: AuthzCtx,
  loaded: LoadedTicket,
  fromStatus: TicketStatus,
  step: Step,
): Promise<boolean> {
  const latest = await latestStatusEvent(tx, ctx, loaded.ticket.id);
  return (
    latest !== undefined &&
    latest.type === step.event &&
    latest.fromStatus === fromStatus &&
    latest.toStatus === loaded.ticket.status &&
    latest.actorUserId === ctx.userId
  );
}

interface Applied {
  set?: Partial<typeof tickets.$inferInsert>;
  note: string | null;
  /** Written to the audit row's `reason` (a fixed word, never free text). */
  auditReason?: string | null;
}

/**
 * The shared body of the status actions: lock, check `fromStatus` (a retry returns unchanged),
 * check the transition table, let `apply` add the action's own checks and changes, then write
 * the row, the event and the audit row.
 */
async function runStep(
  ctx: AuthzCtx,
  deps: MaintenanceDeps,
  input: {
    ticketId: string;
    fromStatus: TicketStatus;
    step: Step;
    doing: string;
    /** Extra retry condition (assign: the same assignee). */
    sameRequest?: (ticket: TicketRecord) => boolean;
    apply: (tx: Transaction, loaded: LoadedTicket, now: Date) => Promise<Applied | "unchanged">;
  },
): Promise<TicketChange> {
  const { step } = input;
  return withTenant(
    ctx,
    async (tx) => {
      const loaded = await loadTicket(tx, ctx, "ticket.manage", input.ticketId, "update");
      const { ticket } = loaded;
      const unchanged = { ticketId: ticket.id, status: ticket.status, changed: false };
      if (ticket.status !== input.fromStatus) {
        const same = input.sameRequest ? input.sameRequest(ticket) : true;
        if (same && (await isRetry(tx, ctx, loaded, input.fromStatus, step))) return unchanged;
        throw stale();
      }
      if (!step.from.includes(ticket.status)) throw invalid(ticket, input.doing);
      const now = clockOf(deps).now();
      const applied = await input.apply(tx, loaded, now);
      if (applied === "unchanged") return unchanged;

      const [after] = await tx
        .update(tickets)
        .set({ status: step.to, updatedAt: now, ...applied.set })
        .where(and(eq(tickets.id, ticket.id), eq(tickets.orgId, ctx.orgId)))
        .returning();
      const eventId = await insertEvent(tx, ctx, ticket.id, {
        type: step.event,
        fromStatus: ticket.status,
        toStatus: step.to,
        note: applied.note,
      });
      // communications: in-app notices in this transaction (a confirm is the resident's own act).
      const change = step === TRANSITIONS.confirm ? undefined : NOTIFIED[step.event];
      if (change) {
        await notifyTicketChange(tx, ctx, {
          change,
          ticket: after!,
          eventId,
          residentUserId: loaded.residentUserId,
          now,
        });
      }
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: step.audit,
        entity: { type: "ticket", id: ticket.id },
        propertyId: ticket.propertyId,
        reason: applied.auditReason ?? null,
        before: snapshotOf(ticket),
        after: snapshotOf(after!),
      });
      return { ticketId: ticket.id, status: after!.status, changed: true };
    },
    deps.database ?? db(),
  );
}

/**
 * `assignTicket` (`ticket.manage`, triage roles, AC4): to an active maintenance or warden
 * member whose scope covers the ticket's property (`ASSIGNEE_NOT_ELIGIBLE` otherwise; another
 * organisation's membership id is `NOT_FOUND`). The status becomes `assigned` from `open`,
 * `reopened`, `assigned` (reassign) or `in_progress`; the responsible team is the assignee's
 * role. Assigning the current assignee again changes nothing.
 */
export async function assignTicket(
  ctx: AuthzCtx,
  rawInput: z.input<typeof assignTicketSchema>,
  deps: MaintenanceDeps = {},
): Promise<TicketChange> {
  const input = assignTicketSchema.parse(rawInput);
  requireTriage(ctx);
  return runStep(ctx, deps, {
    ticketId: input.ticketId,
    fromStatus: input.fromStatus,
    step: TRANSITIONS.assign,
    doing: "assigned",
    sameRequest: (ticket) => ticket.assigneeMembershipId === input.assigneeMembershipId,
    apply: async (tx, { ticket }) => {
      const member = await loadEligibleMember(
        tx,
        ctx.orgId,
        input.assigneeMembershipId,
        ticket.propertyId,
        TICKET_ASSIGNEE_ROLES,
      );
      if (
        ticket.assigneeMembershipId === member.membershipId &&
        (ticket.status === "assigned" || ticket.status === "in_progress")
      ) {
        return "unchanged";
      }
      const team = member.role === "warden" ? "warden" : "maintenance";
      return {
        set: { assigneeMembershipId: member.membershipId, team },
        note: `Assigned to ${member.name} (${TICKET_TEAM_LABELS[team]})`,
      };
    },
  });
}

/**
 * `updateTicketStatus` (`ticket.manage`, AC5): start (`assigned` or `reopened` → `in_progress`,
 * needs an assignee) or resolve (needs a note, 1 to 1,000 characters), by the assignee or a
 * triage role. A resident is `FORBIDDEN`; a maintenance member works only their own tickets
 * (anyone else's is `NOT_FOUND`).
 */
export async function updateTicketStatus(
  ctx: AuthzCtx,
  rawInput: z.input<typeof updateTicketStatusSchema>,
  deps: MaintenanceDeps = {},
): Promise<TicketChange> {
  const input = updateTicketStatusSchema.parse(rawInput);
  if (whoIs(ctx) === "resident") throw forbidden();
  const start = input.action === "start";
  return runStep(ctx, deps, {
    ticketId: input.ticketId,
    fromStatus: input.fromStatus,
    step: start ? TRANSITIONS.start : TRANSITIONS.resolve,
    doing: start ? "started" : "resolved",
    apply: async (_tx, { ticket }, now) => {
      if (start) {
        if (!ticket.assigneeMembershipId) {
          throw new AppError(
            "INVALID_TRANSITION",
            "Assign this ticket to someone before work starts.",
          );
        }
        return { note: input.note ?? null };
      }
      return { set: { resolvedAt: now }, note: input.note ?? null };
    },
  });
}

/**
 * `closeTicket` (`ticket.manage`, triage roles, AC6): a resolved ticket closes; an unresolved
 * one only with a reason (duplicate, not reproducible, withdrawn).
 */
export async function closeTicket(
  ctx: AuthzCtx,
  rawInput: z.input<typeof closeTicketSchema>,
  deps: MaintenanceDeps = {},
): Promise<TicketChange> {
  const input = closeTicketSchema.parse(rawInput);
  requireTriage(ctx);
  return runStep(ctx, deps, {
    ticketId: input.ticketId,
    fromStatus: input.fromStatus,
    step: TRANSITIONS.close,
    doing: "closed",
    apply: async (_tx, { ticket }, now) => {
      if (ticket.status === "resolved") {
        return { set: { closedAt: now }, note: input.note ?? null };
      }
      if (!input.reason) {
        throw new AppError("VALIDATION_FAILED", "Choose why it is closed.", {
          reason: ["Choose why it is closed."],
        });
      }
      const label = CLOSE_REASON_LABELS[input.reason];
      return {
        set: { closedAt: now },
        note: input.note ? `${label}: ${input.note}` : label,
        auditReason: input.reason,
      };
    },
  });
}

/** `confirmResolution` (`ticket.manage`, the resident, own ticket, AC6): resolved → closed. */
export async function confirmResolution(
  ctx: AuthzCtx,
  rawInput: z.input<typeof confirmResolutionSchema>,
  deps: MaintenanceDeps = {},
): Promise<TicketChange> {
  const input = confirmResolutionSchema.parse(rawInput);
  if (whoIs(ctx) !== "resident") throw forbidden();
  return runStep(ctx, deps, {
    ticketId: input.ticketId,
    fromStatus: input.fromStatus,
    step: TRANSITIONS.confirm,
    doing: "confirmed",
    apply: async (_tx, _loaded, now) => ({
      set: { closedAt: now },
      note: input.note ?? "Confirmed by the resident",
    }),
  });
}

/**
 * `reopenTicket` (`ticket.manage`, the resident for their own ticket or a triage role, AC6):
 * a resolved or closed ticket, with a reason, within `TICKET_REOPEN_DAYS` of `resolved_at`
 * (resolved) or `closed_at` (closed) by the Clock. The assignee and team stay; the timeline
 * keeps every earlier event.
 */
export async function reopenTicket(
  ctx: AuthzCtx,
  rawInput: z.input<typeof reopenTicketSchema>,
  deps: MaintenanceDeps = {},
): Promise<TicketChange> {
  const input = reopenTicketSchema.parse(rawInput);
  if (whoIs(ctx) === "assignee") throw forbidden();
  const days = reopenDays(deps);
  return runStep(ctx, deps, {
    ticketId: input.ticketId,
    fromStatus: input.fromStatus,
    step: TRANSITIONS.reopen,
    doing: "reopened",
    apply: async (_tx, { ticket }, now) => {
      if (!withinReopenWindow(ticket, now, days)) {
        throw new AppError(
          "INVALID_TRANSITION",
          `This ticket can no longer be reopened (the limit is ${days} days). Raise a new ticket instead.`,
        );
      }
      return { note: input.reason };
    },
  });
}

/** Whether a resolved or closed ticket is still inside the reopen window. */
export function withinReopenWindow(ticket: TicketRecord, now: Date, days: number): boolean {
  const since = ticket.status === "resolved" ? ticket.resolvedAt : ticket.closedAt;
  if (!since) return false;
  return now.getTime() - since.getTime() <= days * 86_400_000;
}

/**
 * `setTicketPriority` (`ticket.manage`, triage roles, AC4): any status but `closed`, with a
 * `priority_changed` event. The same priority again changes nothing.
 */
export async function setTicketPriority(
  ctx: AuthzCtx,
  rawInput: z.input<typeof setTicketPrioritySchema>,
  deps: MaintenanceDeps = {},
): Promise<TicketChange> {
  const input = setTicketPrioritySchema.parse(rawInput);
  requireTriage(ctx);
  let jobIds: string[] = [];
  const change = await withTenant(
    ctx,
    async (tx) => {
      const { ticket } = await loadTicket(tx, ctx, "ticket.manage", input.ticketId, "update");
      const unchanged = { ticketId: ticket.id, status: ticket.status, changed: false };
      if (ticket.status === "closed") throw invalid(ticket, "changed in priority");
      if (ticket.priority === input.priority) return unchanged;
      const [after] = await tx
        .update(tickets)
        .set({ priority: input.priority, updatedAt: clockOf(deps).now() })
        .where(and(eq(tickets.id, ticket.id), eq(tickets.orgId, ctx.orgId)))
        .returning();
      await insertEvent(tx, ctx, ticket.id, {
        type: "priority_changed",
        note: `${TICKET_PRIORITY_LABELS[ticket.priority]} → ${TICKET_PRIORITY_LABELS[input.priority]}`,
      });
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "ticket.priority_changed",
        entity: { type: "ticket", id: ticket.id },
        propertyId: ticket.propertyId,
        before: snapshotOf(ticket),
        after: snapshotOf(after!),
      });
      // Raised to emergency from anything else: routed in this transaction (the event), mailed
      // by the jobs after it. Lowering and raising again routes again.
      if (input.priority === "emergency") jobIds = await routeEmergency(tx, ctx, after!, deps);
      return { ticketId: ticket.id, status: after!.status, changed: true };
    },
    deps.database ?? db(),
  );
  await kickEmergencyMail(ctx.orgId, jobIds, deps);
  return change;
}

/** What the caller may do with a ticket right now, for the pages (the services still decide). */
export interface TicketActions {
  assign: boolean;
  setPriority: boolean;
  start: boolean;
  resolve: boolean;
  close: boolean;
  confirm: boolean;
  reopen: boolean;
  /** Photos can be added while the ticket is not closed. */
  addPhoto: boolean;
}

export function ticketActions(
  ctx: AuthzCtx,
  ticket: TicketRecord,
  now: Date,
  days: number,
): TicketActions {
  const none: TicketActions = {
    assign: false,
    setPriority: false,
    start: false,
    resolve: false,
    close: false,
    confirm: false,
    reopen: false,
    addPhoto: false,
  };
  let who: Who;
  try {
    who = whoIs(ctx);
  } catch {
    return none;
  }
  const status = ticket.status;
  const can = (step: Step) => step.from.includes(status);
  const addPhoto = status !== "closed";
  const reopenable = can(TRANSITIONS.reopen) && withinReopenWindow(ticket, now, days);
  if (who === "triage") {
    return {
      assign: can(TRANSITIONS.assign),
      setPriority: status !== "closed",
      start: can(TRANSITIONS.start) && ticket.assigneeMembershipId !== null,
      resolve: can(TRANSITIONS.resolve),
      close: can(TRANSITIONS.close),
      confirm: false,
      reopen: reopenable,
      addPhoto,
    };
  }
  if (who === "assignee") {
    return {
      ...none,
      start: can(TRANSITIONS.start) && ticket.assigneeMembershipId !== null,
      resolve: can(TRANSITIONS.resolve),
      addPhoto,
    };
  }
  return { ...none, confirm: can(TRANSITIONS.confirm), reopen: reopenable, addPhoto };
}
