import "server-only";
import { and, asc, count, desc, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { TICKET_CATEGORIES, TICKET_PRIORITIES, TICKET_STATUSES } from "@/lib/maintenance";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import {
  beds,
  memberships,
  properties,
  residents,
  rooms,
  ticketEvents,
  tickets,
  user,
} from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type Access, type AuthzCtx } from "../identity/authorize";
import { roleAllows } from "../identity/permissions";
import { assertPropertyWritable } from "../inventory/common";
import { loadResident } from "../residents/common";
import {
  idempotencyKeyField,
  idField,
  insertEvent,
  loadTicket,
  notFound,
  pageSizeOf,
  forbidden,
  reopenDays,
  clockOf,
  snapshotOf,
  uniqueViolation,
  UUID,
  type MaintenanceDeps,
  type TicketRecord,
} from "./common";
import { kickEmergencyMail, routeEmergency } from "./emergency";
import { photosOf, type TicketPhoto } from "./photos";
import { ticketActions, type TicketActions } from "./workflow";

/*
 * Tickets (F12.1, spec maintenance): raise, queue, detail. Reads need `ticket.view`, writes
 * `ticket.manage`; both are ◐ for maintenance (assigned) and residents (own), so a list is
 * filtered to the caller's own tickets and a detail of anyone else's is `NOT_FOUND`.
 */

const blankToNull = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? null : value;

const optionalId = z.preprocess(blankToNull, idField.nullable().default(null));

export const TITLE_MAX = 120;
export const DESCRIPTION_MAX = 2000;
export const LOCATION_NOTE_MAX = 200;

export const ticketFields = {
  category: z.enum(TICKET_CATEGORIES, { error: "Choose a category." }),
  priority: z.enum(TICKET_PRIORITIES, { error: "Choose a priority." }).default("normal"),
  title: z
    .string({ error: "Enter a title." })
    .trim()
    .min(1, "Enter a title.")
    .max(TITLE_MAX, `Use at most ${TITLE_MAX} characters.`),
  description: z
    .string({ error: "Describe the problem." })
    .trim()
    .min(1, "Describe the problem.")
    .max(DESCRIPTION_MAX, `Use at most ${DESCRIPTION_MAX} characters.`),
  locationNote: z.preprocess(
    blankToNull,
    z
      .string()
      .trim()
      .max(LOCATION_NOTE_MAX, `Use at most ${LOCATION_NOTE_MAX} characters.`)
      .nullable()
      .default(null),
  ),
};

export const createTicketSchema = z.strictObject({
  // Staff choose the property; a resident's comes from their profile (and is ignored here).
  propertyId: z.preprocess(blankToNull, idField.nullable().default(null)),
  roomId: optionalId,
  bedId: optionalId,
  residentId: optionalId,
  ...ticketFields,
  idempotencyKey: idempotencyKeyField,
});

export const ticketIdSchema = z.strictObject({ ticketId: idField });

export interface CreatedTicket {
  ticketId: string;
  /** False when a retry with the same key returned the first ticket. */
  created: boolean;
}

function validation(field: string, message: string): AppError {
  return new AppError("VALIDATION_FAILED", message, { [field]: [message] });
}

interface Place {
  propertyId: string;
  roomId: string | null;
  bedId: string | null;
  residentId: string | null;
}

type Tx = Parameters<Parameters<typeof withTenant>[1]>[0];

/**
 * Where a staff ticket is: a property in the caller's scope that is not archived, an optional
 * room of it, an optional bed of that room, and an optional resident the caller may see.
 */
async function staffPlace(
  tx: Tx,
  ctx: AuthzCtx,
  input: z.output<typeof createTicketSchema>,
): Promise<Place> {
  if (!input.propertyId) throw validation("propertyId", "Choose a property.");
  if (!UUID.test(input.propertyId)) throw notFound();
  const property = await assertPropertyWritable(tx, ctx, "property.view", input.propertyId);

  if (input.bedId && !input.roomId) throw validation("roomId", "Choose the room first.");
  if (input.roomId) {
    const [room] = UUID.test(input.roomId)
      ? await tx
          .select({ id: rooms.id })
          .from(rooms)
          .where(
            and(
              eq(rooms.id, input.roomId),
              eq(rooms.orgId, ctx.orgId),
              eq(rooms.propertyId, property.id),
            ),
          )
      : [];
    if (!room) throw validation("roomId", "Choose a room of this property.");
  }
  if (input.bedId) {
    const [bed] = UUID.test(input.bedId)
      ? await tx
          .select({ id: beds.id })
          .from(beds)
          .where(
            and(
              eq(beds.id, input.bedId),
              eq(beds.orgId, ctx.orgId),
              eq(beds.roomId, input.roomId!),
            ),
          )
      : [];
    if (!bed) throw validation("bedId", "Choose a bed of this room.");
  }
  if (input.residentId) await loadResident(tx, ctx, "resident.view", input.residentId);
  return {
    propertyId: property.id,
    roomId: input.roomId,
    bedId: input.bedId,
    residentId: input.residentId,
  };
}

/**
 * Where a resident's complaint is: their own record's preferred property (no room or bed: the
 * stay is feature 4's), linked to their record. No record is `NOT_FOUND`; no preferred
 * property is `RESIDENT_NO_PROPERTY`; an archived one is `INVALID_TRANSITION`. Ownership, not
 * property scope, decides for a resident (ADR-005), so no scope check applies.
 */
async function residentPlace(tx: Tx, ctx: AuthzCtx): Promise<Place> {
  const [own] = await tx
    .select({ id: residents.id, propertyId: residents.preferredPropertyId })
    .from(residents)
    .where(and(eq(residents.orgId, ctx.orgId), eq(residents.userId, ctx.userId)));
  if (!own) throw notFound();
  if (!own.propertyId) {
    throw new AppError("RESIDENT_NO_PROPERTY", "Ask the office to add your property first.");
  }
  const [property] = await tx
    .select({ status: properties.status })
    .from(properties)
    .where(and(eq(properties.id, own.propertyId), eq(properties.orgId, ctx.orgId)))
    .for("share");
  if (!property) throw notFound();
  if (property.status === "archived") {
    throw new AppError(
      "INVALID_TRANSITION",
      "Your property is closed, so it can't take new complaints.",
    );
  }
  return { propertyId: own.propertyId, roomId: null, bedId: null, residentId: own.id };
}

/**
 * `createTicket` (`ticket.manage`, AC1): raises a ticket `open` with a `created` event and a
 * `ticket.created` audit row. The property must be in the caller's scope (`NOT_FOUND`) and not
 * archived (`INVALID_TRANSITION`); a room must belong to the property and a bed to the room
 * (`VALIDATION_FAILED`); a linked resident must be visible to the caller (`NOT_FOUND`). The
 * `idempotencyKey` makes a retry return the first ticket with nothing more written.
 */
export async function createTicket(
  ctx: AuthzCtx,
  rawInput: z.input<typeof createTicketSchema>,
  deps: MaintenanceDeps = {},
): Promise<CreatedTicket> {
  const input = createTicketSchema.parse(rawInput);
  // Triage roles and maintenance raise from the staff side, a resident from the portal.
  // Maintenance can't link a resident (no `resident.view`) and works the ticket itself; in a
  // read-only organisation this is `ORG_READ_ONLY` for every role, the resident included.
  const access = authorize(ctx, "ticket.manage");
  const isResident = ctx.role === "resident";
  const selfAssigned = !isResident && access === "own";
  if (selfAssigned && input.residentId) throw forbidden();
  const database = deps.database ?? db();

  const existing = (tx: Parameters<Parameters<typeof withTenant>[1]>[0]) =>
    tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(
        and(
          eq(tickets.orgId, ctx.orgId),
          eq(tickets.idempotencyKey, input.idempotencyKey),
          eq(tickets.raisedByUserId, ctx.userId),
        ),
      );

  try {
    const done = await withTenant(
      ctx,
      async (tx) => {
        const [first] = await existing(tx);
        if (first) return { ticketId: first.id, created: false, jobIds: [] as string[] };

        const place = isResident ? await residentPlace(tx, ctx) : await staffPlace(tx, ctx, input);

        const [row] = await tx
          .insert(tickets)
          .values({
            orgId: ctx.orgId,
            propertyId: place.propertyId,
            roomId: place.roomId,
            bedId: place.bedId,
            residentId: place.residentId,
            raisedByUserId: ctx.userId,
            raisedByRole: ctx.role,
            category: input.category,
            priority: input.priority,
            status: selfAssigned ? "assigned" : "open",
            ...(selfAssigned
              ? { assigneeMembershipId: ctx.membershipId, team: "maintenance" }
              : {}),
            title: input.title,
            description: input.description,
            locationNote: input.locationNote,
            idempotencyKey: input.idempotencyKey,
          })
          .returning();
        await insertEvent(tx, ctx, row!.id, { type: "created", toStatus: "open" });
        if (selfAssigned) {
          await insertEvent(tx, ctx, row!.id, {
            type: "assigned",
            fromStatus: "open",
            toStatus: "assigned",
            note: "Assigned to the person who raised it (Maintenance)",
          });
        }
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "ticket.created",
          entity: { type: "ticket", id: row!.id },
          propertyId: row!.propertyId,
          after: snapshotOf(row!),
        });
        // An emergency is routed in the same transaction (the event and the outbox jobs); the
        // kick below sends the mail after commit.
        const jobIds =
          row!.priority === "emergency" ? await routeEmergency(tx, ctx, row!, deps) : [];
        return { ticketId: row!.id, created: true, jobIds };
      },
      database,
    );
    await kickEmergencyMail(ctx.orgId, done.jobIds, deps);
    return { ticketId: done.ticketId, created: done.created };
  } catch (error) {
    // A concurrent retry with the same key won the insert: return its ticket.
    if (uniqueViolation(error) === "tickets_org_idempotency_key") {
      const [first] = await withTenant(ctx, (tx) => existing(tx), database);
      if (first) return { ticketId: first.id, created: false };
      throw new AppError("CONFLICT", "That request was already used. Reload and try again.");
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------------------------

export const listTicketsSchema = z.strictObject({
  /** A status, `all`, or (default) everything not closed. */
  status: z.enum([...TICKET_STATUSES, "all"], { error: "Choose a status." }).optional(),
  priority: z.enum(TICKET_PRIORITIES, { error: "Choose a priority." }).optional(),
  category: z.enum(TICKET_CATEGORIES, { error: "Choose a category." }).optional(),
  propertyId: z.uuid({ error: "Choose a property." }).optional(),
  /** A membership id, or `unassigned`. */
  assignee: z
    .union([z.literal("unassigned"), z.uuid()], { error: "Choose an assignee." })
    .optional(),
  page: z.number().int().min(1).max(100_000).optional(),
});

export interface TicketSummary {
  id: string;
  title: string;
  category: TicketRecord["category"];
  priority: TicketRecord["priority"];
  status: TicketRecord["status"];
  propertyId: string;
  propertyName: string;
  roomNumber: string | null;
  bedCode: string | null;
  locationNote: string | null;
  createdAt: Date;
  team: TicketRecord["team"];
  assigneeName: string | null;
  /** The assignee's membership was revoked: the queue flags it until the ticket is reassigned. */
  assigneeInactive: boolean;
}

export interface TicketPage {
  tickets: TicketSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/** Emergency, high, normal, low (the queue's order). */
const PRIORITY_RANK = sql`case ${tickets.priority}
  when 'emergency' then 0 when 'high' then 1 when 'normal' then 2 else 3 end`;

/** The tickets a caller's property scope admits (empty scope: none). */
function scopeCondition(ctx: AuthzCtx): SQL | undefined {
  if (ctx.propertyScope === "all") return undefined;
  return ctx.propertyScope.length === 0
    ? sql`false`
    : inArray(tickets.propertyId, [...ctx.propertyScope]);
}

/**
 * What a ◐ caller may list: a maintenance member's assigned tickets, a resident's own (through
 * `residents.user_id`; their property scope is empty and doesn't apply, ADR-005).
 */
function ownCondition(ctx: AuthzCtx, access: Access): SQL | undefined {
  if (access === "all") return undefined;
  if (ctx.role === "resident") return eq(residents.userId, ctx.userId);
  return eq(tickets.assigneeMembershipId, ctx.membershipId);
}

/**
 * `listTickets` (`ticket.view`, AC3): filters on status (default: not closed), priority,
 * category, property and assignee; ordered emergency, high, normal, low, then oldest first;
 * paged (`PAGE_SIZE`). Only tickets in the caller's property scope, and for maintenance and
 * residents only their own.
 */
export async function listTickets(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listTicketsSchema> = {},
  deps: MaintenanceDeps = {},
): Promise<TicketPage> {
  const access = authorize(ctx, "ticket.view");
  const input = listTicketsSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  const isResident = ctx.role === "resident";

  const conditions: (SQL | undefined)[] = [
    eq(tickets.orgId, ctx.orgId),
    isResident ? undefined : scopeCondition(ctx),
    ownCondition(ctx, access),
  ];
  if (input.status === undefined) conditions.push(ne(tickets.status, "closed"));
  else if (input.status !== "all") conditions.push(eq(tickets.status, input.status));
  if (input.priority) conditions.push(eq(tickets.priority, input.priority));
  if (input.category) conditions.push(eq(tickets.category, input.category));
  if (input.propertyId) conditions.push(eq(tickets.propertyId, input.propertyId));
  if (input.assignee === "unassigned") conditions.push(isNull(tickets.assigneeMembershipId));
  else if (input.assignee) conditions.push(eq(tickets.assigneeMembershipId, input.assignee));
  const where = and(...conditions);

  const assigneeMembership = alias(memberships, "assignee_membership");
  const assigneeUser = alias(user, "assignee_user");

  return withTenant(
    ctx,
    async (tx) => {
      // The resident join is only for ownership; it adds no resident column to the result.
      const [counted] = await tx
        .select({ total: count() })
        .from(tickets)
        .leftJoin(
          residents,
          and(eq(residents.id, tickets.residentId), eq(residents.orgId, tickets.orgId)),
        )
        .where(where);
      const rows = await tx
        .select({
          id: tickets.id,
          title: tickets.title,
          category: tickets.category,
          priority: tickets.priority,
          status: tickets.status,
          propertyId: tickets.propertyId,
          propertyName: properties.name,
          roomNumber: rooms.number,
          bedCode: beds.code,
          locationNote: tickets.locationNote,
          createdAt: tickets.createdAt,
          team: tickets.team,
          assigneeName: assigneeUser.name,
          assigneeStatus: assigneeMembership.status,
        })
        .from(tickets)
        .innerJoin(
          properties,
          and(eq(properties.id, tickets.propertyId), eq(properties.orgId, tickets.orgId)),
        )
        .leftJoin(rooms, eq(rooms.id, tickets.roomId))
        .leftJoin(beds, eq(beds.id, tickets.bedId))
        .leftJoin(
          residents,
          and(eq(residents.id, tickets.residentId), eq(residents.orgId, tickets.orgId)),
        )
        .leftJoin(
          assigneeMembership,
          and(
            eq(assigneeMembership.id, tickets.assigneeMembershipId),
            eq(assigneeMembership.orgId, tickets.orgId),
          ),
        )
        .leftJoin(assigneeUser, eq(assigneeUser.id, assigneeMembership.userId))
        .where(where)
        // A resident's list reads newest first; the staff queue is by priority, oldest first.
        .orderBy(
          ...(isResident
            ? [desc(tickets.createdAt), desc(tickets.id)]
            : [PRIORITY_RANK, asc(tickets.createdAt), asc(tickets.id)]),
        )
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return {
        tickets: rows.map(({ assigneeStatus, ...row }) => ({
          ...row,
          assigneeInactive: assigneeStatus !== null && assigneeStatus !== "active",
        })),
        total: counted?.total ?? 0,
        page,
        pageSize,
      };
    },
    deps.database ?? db(),
  );
}

// ---------------------------------------------------------------------------------------------
// The detail
// ---------------------------------------------------------------------------------------------

export interface TicketEventView {
  id: number;
  type: (typeof ticketEvents.$inferSelect)["type"];
  fromStatus: TicketRecord["status"] | null;
  toStatus: TicketRecord["status"] | null;
  note: string | null;
  actorName: string | null;
  actorRole: string | null;
  createdAt: Date;
}

export interface TicketDetail {
  id: string;
  title: string;
  description: string;
  category: TicketRecord["category"];
  priority: TicketRecord["priority"];
  status: TicketRecord["status"];
  propertyId: string;
  propertyName: string;
  roomId: string | null;
  roomNumber: string | null;
  bedId: string | null;
  bedCode: string | null;
  locationNote: string | null;
  /** The linked resident's display name only: never a phone, email, ID or document. */
  residentName: string | null;
  /** Only for roles that may open the resident's page (`resident.view`). */
  residentId: string | null;
  team: TicketRecord["team"];
  assigneeMembershipId: string | null;
  assigneeName: string | null;
  assigneeInactive: boolean;
  createdAt: Date;
  resolvedAt: Date | null;
  closedAt: Date | null;
  /** The note of the latest `resolved` event. */
  resolutionNote: string | null;
  raisedByRole: TicketRecord["raisedByRole"];
  events: TicketEventView[];
  /** Uploaded photos, oldest first (a pending upload isn't shown). */
  photos: TicketPhoto[];
  /** What the caller may do with it now (the services still decide). */
  actions: TicketActions;
}

/**
 * `getTicket` (`ticket.view`, AC3, AC8): the ticket and its timeline, oldest first. Another
 * organisation's ticket, one outside the caller's property scope, a maintenance member's
 * unassigned ticket or another resident's → `NOT_FOUND`.
 */
export async function getTicket(
  ctx: AuthzCtx,
  rawInput: z.input<typeof ticketIdSchema>,
  deps: MaintenanceDeps = {},
): Promise<TicketDetail> {
  const { ticketId } = ticketIdSchema.parse(rawInput);
  authorize(ctx, "ticket.view");
  const assigneeMembership = alias(memberships, "assignee_membership");
  const assigneeUser = alias(user, "assignee_user");
  return withTenant(
    ctx,
    async (tx) => {
      const { ticket } = await loadTicket(tx, ctx, "ticket.view", ticketId);
      const [place] = await tx
        .select({
          propertyName: properties.name,
          roomNumber: rooms.number,
          bedCode: beds.code,
        })
        .from(tickets)
        .innerJoin(
          properties,
          and(eq(properties.id, tickets.propertyId), eq(properties.orgId, tickets.orgId)),
        )
        .leftJoin(rooms, eq(rooms.id, tickets.roomId))
        .leftJoin(beds, eq(beds.id, tickets.bedId))
        .where(and(eq(tickets.id, ticket.id), eq(tickets.orgId, ctx.orgId)));
      const [assignee] = ticket.assigneeMembershipId
        ? await tx
            .select({ name: assigneeUser.name, status: assigneeMembership.status })
            .from(assigneeMembership)
            .innerJoin(assigneeUser, eq(assigneeUser.id, assigneeMembership.userId))
            .where(
              and(
                eq(assigneeMembership.id, ticket.assigneeMembershipId),
                eq(assigneeMembership.orgId, ctx.orgId),
              ),
            )
        : [];
      // Only the display name of the resident is selected here.
      const [resident] = ticket.residentId
        ? await tx
            .select({ name: residents.fullName })
            .from(residents)
            .where(and(eq(residents.id, ticket.residentId), eq(residents.orgId, ctx.orgId)))
        : [];
      const events = await tx
        .select({
          id: ticketEvents.id,
          type: ticketEvents.type,
          fromStatus: ticketEvents.fromStatus,
          toStatus: ticketEvents.toStatus,
          note: ticketEvents.note,
          actorName: user.name,
          actorRole: ticketEvents.actorRole,
          createdAt: ticketEvents.createdAt,
        })
        .from(ticketEvents)
        .leftJoin(user, eq(user.id, ticketEvents.actorUserId))
        .where(and(eq(ticketEvents.ticketId, ticket.id), eq(ticketEvents.orgId, ctx.orgId)))
        .orderBy(asc(ticketEvents.id));
      const resolved = [...events].reverse().find((event) => event.type === "resolved");
      return {
        id: ticket.id,
        title: ticket.title,
        description: ticket.description,
        category: ticket.category,
        priority: ticket.priority,
        status: ticket.status,
        propertyId: ticket.propertyId,
        propertyName: place!.propertyName,
        roomId: ticket.roomId,
        roomNumber: place!.roomNumber,
        bedId: ticket.bedId,
        bedCode: place!.bedCode,
        locationNote: ticket.locationNote,
        residentName: resident?.name ?? null,
        residentId:
          ticket.residentId && ctx.role !== "resident" && roleAllows(ctx.role, "resident.view")
            ? ticket.residentId
            : null,
        team: ticket.team,
        assigneeMembershipId: ticket.assigneeMembershipId,
        assigneeName: assignee?.name ?? null,
        assigneeInactive: assignee !== undefined && assignee.status !== "active",
        createdAt: ticket.createdAt,
        resolvedAt: ticket.resolvedAt,
        closedAt: ticket.closedAt,
        resolutionNote: resolved?.note ?? null,
        raisedByRole: ticket.raisedByRole,
        events,
        photos: await photosOf(tx, ctx.orgId, ticket.id),
        actions: ticketActions(ctx, ticket, clockOf(deps).now(), reopenDays(deps)),
      };
    },
    deps.database ?? db(),
  );
}
