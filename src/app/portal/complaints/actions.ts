"use server";

import { action, type Result } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import {
  confirmResolution,
  confirmResolutionSchema,
  confirmTicketPhotoUpload,
  confirmTicketPhotoUploadSchema,
  createTicket,
  createTicketSchema,
  reopenTicket,
  reopenTicketSchema,
  requestTicketPhotoUpload,
  requestTicketPhotoUploadSchema,
  type CreatedTicket,
  type PhotoUpload,
  type TicketChange,
} from "@/server/maintenance";

/*
 * The resident's complaint actions (doc 03 §3.3: `createTicket` for a resident, `confirmResolution`,
 * `reopenTicket`). The organisation comes from the resident's membership (getPortalCtx); every
 * service call is checked against that resident's own tickets.
 */

const create = action(createTicketSchema, async (input) =>
  createTicket(await getPortalCtx(), input),
);

/**
 * `createTicket` for a resident: errors `VALIDATION_FAILED`, `RESIDENT_NO_PROPERTY`
 * ("Ask the office to add your property first."), `ORG_READ_ONLY`, `INVALID_TRANSITION`.
 */
export async function createComplaintAction(input: unknown): Promise<Result<CreatedTicket>> {
  return create(input);
}

const confirm = action(confirmResolutionSchema, async (input) =>
  confirmResolution(await getPortalCtx(), input),
);

/** `confirmResolution`: the resident's own resolved ticket becomes closed. */
export async function confirmResolutionAction(input: unknown): Promise<Result<TicketChange>> {
  return confirm(input);
}

const reopen = action(reopenTicketSchema, async (input) =>
  reopenTicket(await getPortalCtx(), input),
);

/** `reopenTicket` for the resident's own ticket: a reason, within the reopen window. */
export async function reopenComplaintAction(input: unknown): Promise<Result<TicketChange>> {
  return reopen(input);
}

const requestPhoto = action(requestTicketPhotoUploadSchema, async (input) =>
  requestTicketPhotoUpload(await getPortalCtx(), input),
);

/** `requestTicketPhotoUpload` for the resident's own ticket. */
export async function requestComplaintPhotoUploadAction(
  input: unknown,
): Promise<Result<PhotoUpload>> {
  return requestPhoto(input);
}

const confirmPhoto = action(confirmTicketPhotoUploadSchema, async (input) =>
  confirmTicketPhotoUpload(await getPortalCtx(), input),
);

/** `confirmTicketPhotoUpload` for the resident's own ticket; idempotent. */
export async function confirmComplaintPhotoUploadAction(
  input: unknown,
): Promise<Result<{ documentId: string; status: string }>> {
  return confirmPhoto(input);
}
