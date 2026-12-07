import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { propertyDate } from "@/lib/dates";
import type { TicketEventType, TicketStatus } from "@/lib/maintenance";
import type { Database } from "../db/client";
import { memberships, properties, residents, tasks, tickets } from "../db/schema";
import { withTenant } from "../db/tenant";
import { DEMO_PROPERTY_CODE } from "../residents/demo";

/*
 * Demo data for maintenance (spec maintenance "Demo", AC15): tickets on the demo property in
 * every status, one emergency and one reopened with its earlier resolve and close events, some
 * assigned to the demo maintenance account and some raised by the demo resident, and three
 * tasks (one overdue). No photos. Direct inserts under `withTenant`, as app_rw under RLS (no
 * bypass), like `seedDemoResidents`. Idempotent: every ticket and task carries a fixed
 * idempotency key, and what exists is left alone, so a second run changes nothing. No per-row
 * audit rows (the run is recorded once by `demo.seeded`).
 */

export interface DemoMaintenanceSite {
  orgId: string;
  maintenanceUserId: string;
  wardenUserId: string;
  /** The demo resident account (linked to one of the demo residents). */
  residentUserId: string;
}

export interface DemoMaintenanceResult {
  ticketsCreated: number;
  tasksCreated: number;
}

type Who = "warden" | "resident";
interface DemoTicket {
  key: string;
  title: string;
  description: string;
  category: (typeof tickets.$inferInsert)["category"];
  priority: (typeof tickets.$inferInsert)["priority"];
  status: TicketStatus;
  by: Who;
  /** Assigned to the demo maintenance account. */
  assigned: boolean;
  room?: string;
  note?: string;
  /** Days ago for resolved and closed (the row's own dates). */
  resolvedDaysAgo?: number;
  closedDaysAgo?: number;
  /** Timeline after `created` (and `assigned` when assigned): [type, from, to, note, actor]. */
  history: [
    TicketEventType,
    TicketStatus | null,
    TicketStatus | null,
    string | null,
    "warden" | "maintenance" | "resident",
  ][];
}

const key = (n: number) => `00000000-0000-4000-8000-00000000d${String(n).padStart(3, "0")}`;

const TICKETS: DemoTicket[] = [
  {
    key: key(1),
    title: "Dripping tap in the common bathroom",
    description: "The tap on the second floor drips all night.",
    category: "plumbing",
    priority: "normal",
    status: "open",
    by: "warden",
    assigned: false,
    note: "2nd floor common bathroom",
    history: [],
  },
  {
    key: key(2),
    title: "Sparking socket near the bed",
    description: "The wall socket by the bed sparks when a charger is plugged in.",
    category: "electrical",
    priority: "emergency",
    status: "assigned",
    by: "resident",
    assigned: true,
    room: "A102",
    history: [["emergency_routed", null, null, "Emergency alert sent to 3 people", "warden"]],
  },
  {
    key: key(3),
    title: "Wi-Fi drops in Block B",
    description: "The Wi-Fi in Block B disconnects every evening.",
    category: "internet",
    priority: "high",
    status: "assigned",
    by: "warden",
    assigned: true,
    note: "Block B corridor",
    history: [],
  },
  {
    key: key(4),
    title: "Geyser not heating",
    description: "The geyser in the room takes an hour to heat water.",
    category: "appliance",
    priority: "normal",
    status: "in_progress",
    by: "resident",
    assigned: true,
    room: "B201",
    history: [["started", "assigned", "in_progress", null, "maintenance"]],
  },
  {
    key: key(5),
    title: "Wobbly desk",
    description: "One leg of the study desk is loose.",
    category: "furniture",
    priority: "low",
    status: "resolved",
    by: "resident",
    assigned: true,
    room: "B202",
    resolvedDaysAgo: 1,
    history: [
      ["started", "assigned", "in_progress", null, "maintenance"],
      [
        "resolved",
        "in_progress",
        "resolved",
        "Tightened the bolts and added a washer.",
        "maintenance",
      ],
    ],
  },
  {
    key: key(6),
    title: "Room needs deep cleaning",
    description: "Please arrange a deep clean before the next resident arrives.",
    category: "cleaning",
    priority: "low",
    status: "closed",
    by: "warden",
    assigned: true,
    room: "A103",
    resolvedDaysAgo: 5,
    closedDaysAgo: 4,
    history: [
      ["resolved", "assigned", "resolved", "Deep cleaned, floor and bathroom.", "maintenance"],
      ["closed", "resolved", "closed", "Closed by the warden", "warden"],
    ],
  },
  {
    key: key(7),
    title: "Leak under the wash basin",
    description: "Water collects under the basin every morning.",
    category: "plumbing",
    priority: "high",
    status: "reopened",
    by: "resident",
    assigned: true,
    room: "B203",
    resolvedDaysAgo: 3,
    closedDaysAgo: 2,
    history: [
      ["started", "assigned", "in_progress", null, "maintenance"],
      ["resolved", "in_progress", "resolved", "Replaced the washer.", "maintenance"],
      ["closed", "resolved", "closed", "Confirmed by the resident", "resident"],
      ["reopened", "closed", "reopened", "The leak is back after two days.", "resident"],
    ],
  },
];

const DAY = 86_400_000;

export async function seedDemoMaintenance(
  database: Database,
  site: DemoMaintenanceSite,
): Promise<DemoMaintenanceResult> {
  const orgId = site.orgId;
  return withTenant(
    { orgId },
    async (tx) => {
      const [property] = await tx
        .select({ id: properties.id, timezone: properties.timezone })
        .from(properties)
        .where(and(eq(properties.orgId, orgId), eq(properties.code, DEMO_PROPERTY_CODE)));
      // The demo property comes from seedDemoResidents; without it there is nothing to attach to.
      if (!property) return { ticketsCreated: 0, tasksCreated: 0 };

      const memberOf = async (userId: string) => {
        const [row] = await tx
          .select({ id: memberships.id })
          .from(memberships)
          .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
        return row?.id ?? null;
      };
      const maintenanceMembership = await memberOf(site.maintenanceUserId);
      if (!maintenanceMembership) return { ticketsCreated: 0, tasksCreated: 0 };
      const [resident] = await tx
        .select({ id: residents.id })
        .from(residents)
        .where(and(eq(residents.orgId, orgId), eq(residents.userId, site.residentUserId)));
      const roomIds = new Map(
        (
          await tx.execute<{ id: string; number: string }>(
            sql`select id, number from rooms where property_id = ${property.id}`,
          )
        ).rows.map((row) => [row.number, row.id]),
      );
      const actor = {
        warden: site.wardenUserId,
        resident: site.residentUserId,
        maintenance: site.maintenanceUserId,
      } as const;
      const now = Date.now();

      let ticketsCreated = 0;
      const ticketIds = new Map<string, string>();
      for (const demo of TICKETS) {
        const [present] = await tx
          .select({ id: tickets.id })
          .from(tickets)
          .where(and(eq(tickets.orgId, orgId), eq(tickets.idempotencyKey, demo.key)));
        if (present) {
          ticketIds.set(demo.key, present.id);
          continue;
        }
        const [row] = await tx
          .insert(tickets)
          .values({
            orgId,
            propertyId: property.id,
            roomId: demo.room ? (roomIds.get(demo.room) ?? null) : null,
            residentId: demo.by === "resident" && resident ? resident.id : null,
            raisedByUserId: actor[demo.by],
            raisedByRole: demo.by,
            category: demo.category,
            priority: demo.priority,
            status: demo.status,
            title: demo.title,
            description: demo.description,
            locationNote: demo.note ?? null,
            assigneeMembershipId: demo.assigned ? maintenanceMembership : null,
            team: demo.assigned ? "maintenance" : null,
            resolvedAt: demo.resolvedDaysAgo ? new Date(now - demo.resolvedDaysAgo * DAY) : null,
            closedAt: demo.closedDaysAgo ? new Date(now - demo.closedDaysAgo * DAY) : null,
            idempotencyKey: demo.key,
            createdAt: new Date(now - (8 - Number(demo.key.slice(-3))) * DAY),
          })
          .returning({ id: tickets.id });
        ticketIds.set(demo.key, row!.id);
        ticketsCreated += 1;
        // The timeline: raised, assigned (when assigned), then the history. Raw SQL: `app_rw`
        // may insert only the columns named here (migration `maintenance_rls`).
        const events: DemoTicket["history"] = [
          ["created", null, "open", null, demo.by],
          ...(demo.assigned
            ? ([
                [
                  "assigned",
                  "open",
                  "assigned",
                  "Assigned to Demo Maintenance (Maintenance)",
                  "warden",
                ],
              ] as DemoTicket["history"])
            : []),
          ...demo.history,
        ];
        for (const [type, from, to, note, who] of events) {
          await tx.execute(sql`
            insert into ticket_events (org_id, ticket_id, type, from_status, to_status, note,
                                       actor_user_id, actor_role)
            values (${orgId}, ${row!.id}, ${type}, ${from}, ${to}, ${note}, ${actor[who]}, ${who})`);
        }
      }

      const days = (offset: number) =>
        propertyDate(new Date(now + offset * DAY), property.timezone);
      const demoTasks = [
        {
          key: key(101),
          title: "Service the water purifier",
          details: "Replace the filter and log the reading.",
          dueOn: days(-3),
          status: "open" as const,
          ticket: null,
        },
        {
          key: key(102),
          title: "Check the corridor lights in Block A",
          details: null,
          dueOn: days(2),
          status: "open" as const,
          ticket: ticketIds.get(key(3)) ?? null,
        },
        {
          key: key(103),
          title: "Test the fire extinguishers",
          details: "All floors.",
          dueOn: days(-10),
          status: "done" as const,
          ticket: null,
        },
      ];
      let tasksCreated = 0;
      for (const demo of demoTasks) {
        const [present] = await tx
          .select({ id: tasks.id })
          .from(tasks)
          .where(and(eq(tasks.orgId, orgId), eq(tasks.idempotencyKey, demo.key)));
        if (present) continue;
        await tx.insert(tasks).values({
          orgId,
          propertyId: property.id,
          title: demo.title,
          details: demo.details,
          assigneeMembershipId: maintenanceMembership,
          dueOn: demo.dueOn,
          status: demo.status,
          ticketId: demo.ticket,
          createdByUserId: site.wardenUserId,
          completedAt: demo.status === "done" ? new Date(now - 9 * DAY) : null,
          idempotencyKey: demo.key,
        });
        tasksCreated += 1;
      }
      return { ticketsCreated, tasksCreated };
    },
    database,
  );
}
