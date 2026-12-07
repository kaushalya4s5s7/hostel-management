import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  commandCentre,
  listArrivals,
  listOccupancy,
  listOverdue,
  listTickets,
  listVacancy,
} from "@/server/reports";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { adminDatabaseUrl } from "../support/database";
import { fieldErrorsOf, pool, type Org } from "../support/inventory";
import {
  addInvoice,
  addTicket,
  newProperty,
  placeHold,
  placeStay,
  reportClock,
  reportDeps,
  reportOrg,
  newResident,
} from "../support/reports";

/**
 * The other three metrics of the command centre and their drill-downs against the real database
 * as app_rw (dashboard-and-reports-02): AC3 (arrivals), AC4 (overdue dues), AC5 (open tickets),
 * AC6 (tile = list total = rows over every page, with and without the property filter).
 */
afterAll(() => pool.end());

const rd = (clock = reportClock(), pageSize = 20) => ({
  ...reportDeps(clock),
  limits: { PAGE_SIZE: pageSize, MAX_PAGE_SIZE: 100, DASHBOARD_WINDOW_DAYS: 7 },
});

describe("arrivals (AC3)", () => {
  let org: Org;
  let property: Awaited<ReturnType<typeof newProperty>>;

  beforeAll(async () => {
    org = await reportOrg("arr");
    property = await newProperty(org, "AR-1", 8);
    const at = (index: number, from: string, extra = {}) =>
      placeStay(org, {
        propertyId: property.propertyId,
        bedId: property.bedIds[index]!,
        from,
        ...extra,
      });
    await at(0, "2027-01-08", { expected: true });
    await at(1, "2027-01-10", { expected: true });
    await at(2, "2027-01-16", { expected: true });
    await at(3, "2027-01-17", { expected: true });
    // Never arrivals: a checked-in stay, a hold, a cancelled stay.
    await at(4, "2027-01-09");
    await placeHold(org, {
      propertyId: property.propertyId,
      bedId: property.bedIds[5]!,
      expiresAt: "2027-01-11T00:00:00Z",
    });
    await at(6, "2027-01-11", { expected: true, status: "cancelled" });
  });

  // AC3
  it("counts 8, 10 and 16 Jan with a 7-day window on 10 Jan, and 1 of them late", async () => {
    const centre = await commandCentre(org.ownerCtx, {}, rd());
    expect(centre.metrics.arrivals).toEqual({ count: 3, late: 1, windowDays: 7 });
    const list = await listArrivals(org.ownerCtx, {}, rd());
    expect(list.total).toBe(3);
    expect(list.rows.map((row) => [row.startDate, row.late])).toEqual([
      ["2027-01-08", true],
      ["2027-01-10", false],
      ["2027-01-16", false],
    ]);
  });

  // AC3
  it("counts only 8 and 10 Jan with window=1, and refuses window 0 and 32", async () => {
    const list = await listArrivals(org.ownerCtx, { window: 1 }, rd());
    expect(list.rows.map((row) => row.startDate)).toEqual(["2027-01-08", "2027-01-10"]);
    expect(list.windowDays).toBe(1);
    expect(await fieldErrorsOf(listArrivals(org.ownerCtx, { window: 0 }, rd()))).toEqual([
      "window",
    ]);
    expect(await fieldErrorsOf(listArrivals(org.ownerCtx, { window: 32 }, rd()))).toEqual([
      "window",
    ]);
    const wide = await listArrivals(org.ownerCtx, { window: 31 }, rd());
    expect(wide.total).toBe(4);
  });

  // AC3
  it("takes the default window from the limits", async () => {
    const narrow = { ...rd(), limits: { ...rd().limits, DASHBOARD_WINDOW_DAYS: 1 } };
    expect((await commandCentre(org.ownerCtx, {}, narrow)).metrics.arrivals?.count).toBe(2);
  });
});

describe("overdue dues (AC4)", () => {
  let org: Org;
  let property: Awaited<ReturnType<typeof newProperty>>;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    org = await reportOrg("over");
    property = await newProperty(org, "OV-1", 2);
    const a = await newResident(org);
    const b = await newResident(org);
    const c = await newResident(org);
    const base = { propertyId: property.propertyId };
    // Counts: due 9 Jan (1 day), adjusted by -500 (5 days), a deposit (9 days), an ad hoc and
    // a partly paid invoice (7 and 3 days).
    ids.a = await addInvoice(org, {
      ...base,
      residentId: a,
      number: "INV-A",
      dueDate: "2027-01-09",
      totalPaise: 1_000_000,
    });
    ids.e = await addInvoice(org, {
      ...base,
      residentId: b,
      number: "INV-E",
      dueDate: "2027-01-05",
      totalPaise: 300_000,
    });
    await addInvoice(org, {
      ...base,
      residentId: b,
      number: "INV-E-ADJ",
      kind: "adjustment",
      dueDate: "2027-01-05",
      totalPaise: -50_000,
      adjusts: ids.e,
    });
    ids.g = await addInvoice(org, {
      ...base,
      residentId: c,
      number: "INV-G",
      kind: "deposit",
      dueDate: "2027-01-01",
      totalPaise: 500_000,
    });
    ids.h = await addInvoice(org, {
      ...base,
      residentId: c,
      number: "INV-H",
      kind: "adhoc",
      dueDate: "2027-01-03",
      totalPaise: 150_000,
    });
    ids.p = await addInvoice(org, {
      ...base,
      residentId: a,
      number: "INV-P",
      kind: "adhoc",
      status: "partially_paid",
      dueDate: "2027-01-07",
      totalPaise: 20_000,
    });
    // Never: due today, void, adjusted to 0, paid, and an adjustment on its own.
    await addInvoice(org, {
      ...base,
      residentId: b,
      number: "INV-B",
      dueDate: "2027-01-10",
      totalPaise: 999_999,
    });
    await addInvoice(org, {
      ...base,
      residentId: c,
      number: "INV-C",
      dueDate: "2027-01-08",
      status: "void",
      totalPaise: 999_999,
    });
    const f = await addInvoice(org, {
      ...base,
      residentId: a,
      number: "INV-F",
      kind: "adhoc",
      dueDate: "2027-01-05",
      totalPaise: 70_000,
    });
    await addInvoice(org, {
      ...base,
      residentId: a,
      number: "INV-F-ADJ",
      kind: "adjustment",
      dueDate: "2027-01-05",
      totalPaise: -70_000,
      adjusts: f,
    });
    await addInvoice(org, {
      ...base,
      residentId: b,
      number: "INV-D",
      kind: "adhoc",
      status: "paid",
      dueDate: "2027-01-02",
      totalPaise: 999_999,
    });
  });

  // AC4
  it("counts past-due invoices only, with the adjusted amount due, in days-overdue order", async () => {
    const centre = await commandCentre(org.ownerCtx, {}, rd());
    // G 5,000.00 + H 1,500.00 + P 200.00 + E (3,000.00 - 500.00) + A 10,000.00 = 19,200.00
    expect(centre.metrics.overdue).toEqual({ invoices: 5, residents: 3, totalPaise: 1_920_000 });
    const list = await listOverdue(org.ownerCtx, {}, rd());
    expect(list.rows.map((row) => [row.number, row.daysOverdue, row.amountDuePaise])).toEqual([
      ["INV-G", 9, 500_000],
      ["INV-H", 7, 150_000],
      ["INV-E", 5, 250_000],
      ["INV-P", 3, 20_000],
      ["INV-A", 1, 1_000_000],
    ]);
    const sum = list.rows.reduce((total, row) => total + row.amountDuePaise, 0);
    expect(sum).toBe(centre.metrics.overdue!.totalPaise);
  });

  // AC4
  it("keeps only invoices due on or before 8 Jan with minDays=2", async () => {
    const list = await listOverdue(org.ownerCtx, { minDays: 2 }, rd());
    expect(list.rows.map((row) => row.number)).toEqual(["INV-G", "INV-H", "INV-E", "INV-P"]);
    expect(list.total).toBe(4);
    expect(await fieldErrorsOf(listOverdue(org.ownerCtx, { minDays: 366 }, rd()))).toEqual([
      "minDays",
    ]);
    expect(await fieldErrorsOf(listOverdue(org.ownerCtx, { minDays: -1 }, rd()))).toEqual([
      "minDays",
    ]);
  });

  // AC4
  it("judges 'past due' by the property's date: 01:30 on 10 Jan in India is still 9 Jan in UTC", async () => {
    const boundary = reportClock("2027-01-09T20:00:00Z");
    const list = await listOverdue(org.ownerCtx, {}, rd(boundary));
    expect(list.rows.find((row) => row.number === "INV-A")?.daysOverdue).toBe(1);
    const before = reportClock("2027-01-09T10:00:00Z");
    const earlier = await listOverdue(org.ownerCtx, {}, rd(before));
    expect(earlier.rows.map((row) => row.number)).not.toContain("INV-A");
  });
});

describe("open tickets (AC5)", () => {
  let org: Org;
  let property: Awaited<ReturnType<typeof newProperty>>;

  beforeAll(async () => {
    org = await reportOrg("tick");
    property = await newProperty(org, "TK-1", 2);
    const p = property.propertyId;
    await addTicket(org, { propertyId: p, priority: "emergency", status: "open", title: "Fire" });
    await addTicket(org, { propertyId: p, priority: "high", status: "assigned", title: "Pipe" });
    await addTicket(org, {
      propertyId: p,
      priority: "normal",
      status: "in_progress",
      title: "Fan",
      createdAt: "2027-01-04T04:00:00Z",
    });
    await addTicket(org, {
      propertyId: p,
      priority: "emergency",
      status: "reopened",
      title: "Gas",
    });
    await addTicket(org, { propertyId: p, priority: "high", status: "resolved", title: "Done" });
    await addTicket(org, { propertyId: p, priority: "low", status: "closed", title: "Closed" });
    await addTicket(org, { propertyId: p, priority: "high", status: "open", title: "Door" });
  });

  // AC5
  it("counts open, assigned, in progress and reopened tickets, with the emergency count", async () => {
    const centre = await commandCentre(org.ownerCtx, {}, rd());
    expect(centre.metrics.tickets).toEqual({ count: 5, emergency: 2 });
    const list = await listTickets(org.ownerCtx, {}, rd());
    expect(list.total).toBe(5);
    expect(list.rows.map((row) => row.priority)).toEqual([
      "emergency",
      "emergency",
      "high",
      "high",
      "normal",
    ]);
    expect(list.rows.some((row) => ["Done", "Closed"].includes(row.title))).toBe(false);
    const fan = list.rows.find((row) => row.title === "Fan")!;
    expect(fan).toMatchObject({ openedOn: "2027-01-04", ageDays: 6, status: "in_progress" });
  });

  // AC5
  it("filters the list by priority, and the total with it", async () => {
    const high = await listTickets(org.ownerCtx, { priority: "high" }, rd());
    expect(high.total).toBe(2);
    expect(high.rows.map((row) => row.title).sort()).toEqual(["Door", "Pipe"]);
    expect(
      await fieldErrorsOf(listTickets(org.ownerCtx, { priority: "urgent" as never }, rd())),
    ).toEqual(["priority"]);
  });
});

describe("tile = list total = rows over every page (AC6)", () => {
  let org: Org;
  let p1: Awaited<ReturnType<typeof newProperty>>;
  let p2: Awaited<ReturnType<typeof newProperty>>;

  beforeAll(async () => {
    org = await reportOrg("tie");
    p1 = await newProperty(org, "TI-1", 8);
    p2 = await newProperty(org, "TI-2", 8);
    for (const [property, n] of [
      [p1, 5],
      [p2, 4],
    ] as const) {
      for (let i = 0; i < n; i += 1) {
        const { residentId } = await placeStay(org, {
          propertyId: property.propertyId,
          bedId: property.bedIds[i]!,
          from: "2026-12-01",
        });
        await addInvoice(org, {
          propertyId: property.propertyId,
          residentId,
          number: `INV-${property.propertyId.slice(0, 4)}-${i}`,
          dueDate: `2027-01-0${1 + (i % 8)}`,
          totalPaise: 100_000 * (i + 1),
        });
        await addTicket(org, {
          propertyId: property.propertyId,
          priority: i % 2 === 0 ? "high" : "normal",
        });
      }
      for (let i = 5; i < 7; i += 1) {
        await placeStay(org, {
          propertyId: property.propertyId,
          bedId: property.bedIds[i]!,
          from: `2027-01-1${i}`,
          expected: true,
        });
      }
    }
  });

  async function pages<Row>(
    read: (page: number) => Promise<{ rows: Row[]; total: number }>,
    key: (row: Row) => string,
  ) {
    const keys: string[] = [];
    let total = -1;
    for (let page = 1; page < 20; page += 1) {
      const result = await read(page);
      total = result.total;
      if (result.rows.length === 0) break;
      keys.push(...result.rows.map(key));
    }
    expect(new Set(keys).size).toBe(keys.length);
    return { total, keys };
  }

  it.each([undefined, "p1", "p2"] as const)(
    "agrees for all five metrics, filter %s",
    async (which) => {
      const propertyId =
        which === undefined ? undefined : which === "p1" ? p1.propertyId : p2.propertyId;
      const context = rd(reportClock(), 3);
      const centre = await commandCentre(org.ownerCtx, { propertyId }, context);
      const m = centre.metrics;

      const occupancy = await pages(
        (page) => listOccupancy(org.ownerCtx, { propertyId, page }, context),
        (row) => row.stayId,
      );
      expect([occupancy.total, occupancy.keys.length]).toEqual([
        m.occupancy!.occupied,
        m.occupancy!.occupied,
      ]);

      const vacancy = await pages(
        (page) => listVacancy(org.ownerCtx, { propertyId, page }, context),
        (row) => row.bedId,
      );
      expect([vacancy.total, vacancy.keys.length]).toEqual([m.vacancy!.vacant, m.vacancy!.vacant]);

      const arrivals = await pages(
        (page) => listArrivals(org.ownerCtx, { propertyId, page }, context),
        (row) => row.stayId,
      );
      expect([arrivals.total, arrivals.keys.length]).toEqual([
        m.arrivals!.count,
        m.arrivals!.count,
      ]);

      const overdue = await pages(
        (page) => listOverdue(org.ownerCtx, { propertyId, page }, context),
        (row) => row.invoiceId,
      );
      expect([overdue.total, overdue.keys.length]).toEqual([
        m.overdue!.invoices,
        m.overdue!.invoices,
      ]);

      const tickets = await pages(
        (page) => listTickets(org.ownerCtx, { propertyId, page }, context),
        (row) => row.ticketId,
      );
      expect([tickets.total, tickets.keys.length]).toEqual([m.tickets!.count, m.tickets!.count]);

      // The data is not trivial.
      expect(occupancy.total).toBeGreaterThan(3);
      expect(arrivals.total).toBeGreaterThan(1);
    },
  );

  it("reads all five metrics of one view from one snapshot, whatever is written between the reads", async () => {
    const before = await commandCentre(org.ownerCtx, {}, rd());
    const b = before.metrics;
    // Between the metrics, another session commits a check-in, an overdue invoice, a ticket and
    // an arrival. A plain administrator connection does the writing: a tenant transaction can't
    // be opened inside the one being read (R69).
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    const [r1, r2] = [await newResident(org), await newResident(org)];
    const stay = (
      property: string,
      resident: string,
      bed: string,
      from: string,
      arrived: boolean,
    ) =>
      admin.query(
        `insert into stays (org_id, property_id, resident_id, bed_id, kind, status, period,
                            monthly_rate_paise, deposit_paise, billing_cycle, billing_start,
                            checked_in_at)
         values ($1, $2, $3, $4, 'stay', 'active', daterange($5::date, null), 1000, 0, 'monthly',
                 $6, $7)`,
        [
          org.orgId,
          property,
          resident,
          bed,
          from,
          arrived ? from : null,
          arrived ? `${from}T05:00:00Z` : null,
        ],
      );
    const writes: Record<string, () => Promise<unknown>> = {
      occupancy: async () => {
        await stay(p1.propertyId, r1, p1.bedIds[7]!, "2026-12-01", true);
        // An invoice and its lines are checked together at commit.
        await admin.query("begin");
        const { rows } = await admin.query<{ id: string }>(
          `insert into invoices (org_id, property_id, resident_id, number, kind, issue_date,
                                 due_date, total_paise, snapshot, period_start)
           values ($1, $2, $3, $4, 'cycle', '2026-12-01', '2027-01-01', 777000, '{}'::jsonb,
                   '2027-01-01') returning id`,
          [org.orgId, p1.propertyId, r1, `INV-SNAP-${randomUUID().slice(0, 8)}`],
        );
        await admin.query(
          `insert into invoice_lines (org_id, invoice_id, kind, description, amount_paise, position)
           values ($1, $2, 'fee', 'Line', 777000, 0)`,
          [org.orgId, rows[0]!.id],
        );
        await admin.query("commit");
      },
      vacancy: () =>
        admin.query(
          `insert into tickets (org_id, property_id, raised_by_user_id, raised_by_role, category,
                                priority, title, description, idempotency_key)
           values ($1, $2, $3, 'owner', 'plumbing', 'emergency', 'Snap', 'Snap', $4)`,
          [org.orgId, p1.propertyId, org.ownerId, randomUUID()],
        ),
      arrivals: () => stay(p2.propertyId, r2, p2.bedIds[7]!, "2027-01-11", false),
    };
    const during = await commandCentre(
      org.ownerCtx,
      {},
      {
        ...rd(),
        afterMetric: async (name) => {
          await writes[name]?.();
        },
      },
    );
    // The snapshot holds: every metric is the state before any of the writes.
    expect(during.metrics).toEqual(b);
    // And the writes did commit: the next view sees them in every metric they touch.
    await admin.end();
    const after = await commandCentre(org.ownerCtx, {}, rd());
    expect(after.metrics.occupancy!.occupied).toBe(b.occupancy!.occupied + 1);
    expect(after.metrics.vacancy!.vacant).toBe(b.vacancy!.vacant - 2);
    expect(after.metrics.arrivals!.count).toBe(b.arrivals!.count + 1);
    expect(after.metrics.overdue!.invoices).toBe(b.overdue!.invoices + 1);
    expect(after.metrics.tickets!.emergency).toBe(b.tickets!.emergency + 1);
    expect(Object.keys(after.metrics).sort()).toEqual([
      "arrivals",
      "departures",
      "occupancy",
      "overdue",
      "tickets",
      "vacancy",
    ]);
  });
});
