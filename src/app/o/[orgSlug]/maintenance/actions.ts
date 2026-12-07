"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import {
  assignTicket,
  assignTicketSchema,
  closeTicket,
  closeTicketSchema,
  createTask,
  createTaskSchema,
  createTicket,
  createTicketSchema,
  confirmTicketPhotoUpload,
  confirmTicketPhotoUploadSchema,
  reopenTicket,
  reopenTicketSchema,
  requestTicketPhotoUpload,
  requestTicketPhotoUploadSchema,
  setTicketPriority,
  setTicketPrioritySchema,
  updateTask,
  updateTicketStatus,
  type CreatedTask,
  type CreatedTicket,
  type PhotoUpload,
  type TaskChange,
  type TicketChange,
} from "@/server/maintenance";

/*
 * Maintenance actions (doc 03 §3.3, `ticket.manage`). Each resolves the context from the
 * organisation slug first; the service authorises, scopes and audits.
 */

const orgSlug = z.string().max(64);

const create = action(createTicketSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  createTicket(await getCtx(orgSlug), input),
);

/**
 * `createTicket`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND` (property or resident
 * outside the caller's scope), `INVALID_TRANSITION` (archived property). A retry with the same
 * `idempotencyKey` returns the first ticket.
 */
export async function createTicketAction(input: unknown): Promise<Result<CreatedTicket>> {
  return create(input);
}

const assign = action(assignTicketSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  assignTicket(await getCtx(orgSlug), input),
);

/**
 * `assignTicket` (`ticket.manage`, triage roles): errors `ASSIGNEE_NOT_ELIGIBLE`, `NOT_FOUND`,
 * `INVALID_TRANSITION` (a stale `fromStatus` reads "This ticket changed meanwhile").
 */
export async function assignTicketAction(input: unknown): Promise<Result<TicketChange>> {
  return assign(input);
}

const priority = action(
  setTicketPrioritySchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => setTicketPriority(await getCtx(orgSlug), input),
);

/** `setTicketPriority` (`ticket.manage`, triage roles): not on a closed ticket. */
export async function setTicketPriorityAction(input: unknown): Promise<Result<TicketChange>> {
  return priority(input);
}

// A discriminated union can't be `.extend`ed: the shape check is repeated, the service applies
// the real schema (resolve needs a note).
const status = action(
  z.strictObject({
    orgSlug,
    ticketId: z.string().max(64),
    fromStatus: z.string().max(20),
    action: z.enum(["start", "resolve"]),
    note: z.string().max(1000).optional(),
  }),
  async ({ orgSlug, ...input }) => updateTicketStatus(await getCtx(orgSlug), input as never),
);

/** `updateTicketStatus` (start or resolve; the assignee or a triage role). */
export async function updateTicketStatusAction(input: unknown): Promise<Result<TicketChange>> {
  return status(input);
}

const close = action(closeTicketSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  closeTicket(await getCtx(orgSlug), input),
);

/** `closeTicket` (`ticket.manage`, triage roles): an unresolved ticket needs a reason. */
export async function closeTicketAction(input: unknown): Promise<Result<TicketChange>> {
  return close(input);
}

const reopen = action(reopenTicketSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  reopenTicket(await getCtx(orgSlug), input),
);

/** `reopenTicket` (triage roles): a reason, within the reopen window. */
export async function reopenTicketAction(input: unknown): Promise<Result<TicketChange>> {
  return reopen(input);
}

const requestPhoto = action(
  requestTicketPhotoUploadSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => requestTicketPhotoUpload(await getCtx(orgSlug), input),
);

/**
 * `requestTicketPhotoUpload` (`ticket.manage`): errors `FILE_TYPE_NOT_ALLOWED`,
 * `FILE_TOO_LARGE`, `TOO_MANY_PHOTOS`, `INVALID_TRANSITION` (closed ticket).
 */
export async function requestTicketPhotoUploadAction(input: unknown): Promise<Result<PhotoUpload>> {
  return requestPhoto(input);
}

const confirmPhoto = action(
  confirmTicketPhotoUploadSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => confirmTicketPhotoUpload(await getCtx(orgSlug), input),
);

/** `confirmTicketPhotoUpload`: errors `UPLOAD_MISSING`, `UPLOAD_MISMATCH`; idempotent. */
export async function confirmTicketPhotoUploadAction(
  input: unknown,
): Promise<Result<{ documentId: string; status: string }>> {
  return confirmPhoto(input);
}

const createTaskAct = action(createTaskSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  createTask(await getCtx(orgSlug), input),
);

/**
 * `createTask` (`task.manage`, triage roles): errors `ASSIGNEE_NOT_ELIGIBLE`,
 * `VALIDATION_FAILED` (a ticket of another property), `NOT_FOUND`, `INVALID_TRANSITION`
 * (archived property). A retry with the same `idempotencyKey` returns the first task.
 */
export async function createTaskAction(input: unknown): Promise<Result<CreatedTask>> {
  return createTaskAct(input);
}

// The shape check of a discriminated union that can't be `.extend`ed; the service applies the
// real schema.
const updateTaskAct = action(
  z.looseObject({
    orgSlug,
    taskId: z.string().max(64),
    action: z.enum(["done", "cancel", "edit"]),
  }),
  async ({ orgSlug, ...input }) => updateTask(await getCtx(orgSlug), input as never),
);

/**
 * `updateTask` (`task.manage`): the assignee marks it done; triage roles also edit, reassign
 * and cancel. Errors `FORBIDDEN`, `INVALID_TRANSITION`, `NOT_FOUND`.
 */
export async function updateTaskAction(input: unknown): Promise<Result<TaskChange>> {
  return updateTaskAct(input);
}
