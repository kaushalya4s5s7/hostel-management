import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { memberships } from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { createTask, listTasks, updateTask } from "@/server/maintenance/tasks";
import {
  codeOf,
  database,
  fieldErrorsOf,
  newStaff,
  pool,
  setSubscription,
} from "../support/inventory";
import {
  auditCount,
  maintenanceDeps,
  newResidentAccount,
  newSite,
  raise,
  type Site,
} from "../support/maintenance";

/**
 * Staff tasks against the real database (maintenance-04): AC12 (create, eligibility, ticket in
 * the same property, done by the assignee, overdue by the Clock in the property's zone,
 * idempotency) and AC8, tasks part (maintenance sees only their own).
 */
afterAll(() => pool.end());

const clock = fakeClock("2026-12-07T10:00:00Z");
const deps = { ...maintenanceDeps, clock };

let site: Site;
let warden: Awaited<ReturnType<typeof newStaff>>;
let plumber: Awaited<ReturnType<typeof newStaff>>;
let other: Awaited<ReturnType<typeof newStaff>>;
let elsewhere: Awaited<ReturnType<typeof newStaff>>;

beforeAll(async () => {
  site = await newSite("tasks");
  warden = await newStaff(site.org, "warden", [site.p1]);
  plumber = await newStaff(site.org, "maintenance", [site.p1]);
  other = await newStaff(site.org, "maintenance", [site.p1]);
  elsewhere = await newStaff(site.org, "maintenance", [site.p2]);
});

type Input = Parameters<typeof createTask>[1];
const make = (ctx = warden.ctx, extra: Partial<Input> = {}) =>
  createTask(
    ctx,
    {
      propertyId: site.p1,
      title: "Service the geyser",
      assigneeMembershipId: plumber.membershipId,
      dueOn: "2026-12-10",
      idempotencyKey: randomUUID(),
      ...extra,
    },
    deps,
  );

describe("createTask (AC12)", () => {
  // AC12
  it("creates a task for an eligible member with a due date and a P1 ticket, with one audit row", async () => {
    const { ticketId } = await raise(warden.ctx, { propertyId: site.p1 }, deps);
    const { taskId, created } = await make(warden.ctx, { ticketId, details: "Check the valve" });
    expect(created).toBe(true);
    const listed = await listTasks(warden.ctx, {}, deps);
    expect(listed.tasks.find((t) => t.id === taskId)).toMatchObject({
      title: "Service the geyser",
      dueOn: "2026-12-10",
      status: "open",
      assigneeName: plumber.userId,
      ticketId,
      overdue: false,
    });
    expect(await auditCount(site.org.orgId, "task.created", taskId)).toBe(1);
  });

  // AC12
  it("refuses an ineligible assignee, another property's ticket and a bad date", async () => {
    const accountant = await newStaff(site.org, "accountant", "all");
    const resident = await newResidentAccount(site.org, site.p1);
    const revoked = await newStaff(site.org, "maintenance", [site.p1]);
    await withTenant(
      site.org,
      (tx) =>
        tx
          .update(memberships)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(eq(memberships.id, revoked.membershipId)),
      database,
    );
    for (const who of [
      accountant.membershipId,
      resident.membershipId,
      revoked.membershipId,
      elsewhere.membershipId,
    ]) {
      expect(await codeOf(make(warden.ctx, { assigneeMembershipId: who }))).toBe(
        "ASSIGNEE_NOT_ELIGIBLE",
      );
    }
    const p2Ticket = (await raise(site.org.ownerCtx, { propertyId: site.p2 }, deps)).ticketId;
    expect(await codeOf(make(site.org.ownerCtx, { ticketId: p2Ticket }))).toBe("VALIDATION_FAILED");
    expect(await fieldErrorsOf(make(site.org.ownerCtx, { ticketId: p2Ticket }))).toEqual([
      "ticketId",
    ]);
    expect(await fieldErrorsOf(make(warden.ctx, { dueOn: "2026-02-31" }))).toEqual(["dueOn"]);
    expect(await fieldErrorsOf(make(warden.ctx, { title: " " }))).toEqual(["title"]);
  });

  // AC12
  it("lets an owner assign a warden, answers NOT_FOUND for another organisation's membership and an out-of-scope property", async () => {
    expect(
      await codeOf(make(site.org.ownerCtx, { assigneeMembershipId: warden.membershipId })),
    ).toBe("ok");
    const foreign = await newSite("tasksx");
    const foreignStaff = await newStaff(foreign.org, "maintenance", "all");
    expect(
      await codeOf(make(warden.ctx, { assigneeMembershipId: foreignStaff.membershipId })),
    ).toBe("NOT_FOUND");
    expect(await codeOf(make(warden.ctx, { propertyId: site.p2 }))).toBe("NOT_FOUND");
    expect(await codeOf(make(warden.ctx, { ticketId: randomUUID() }))).toBe("NOT_FOUND");
  });

  // AC12
  it("returns one task for one idempotency key, also under concurrency", async () => {
    const key = randomUUID();
    const first = await make(warden.ctx, { idempotencyKey: key });
    const second = await make(warden.ctx, { idempotencyKey: key });
    expect(second).toEqual({ taskId: first.taskId, created: false });
    expect(await auditCount(site.org.orgId, "task.created", first.taskId)).toBe(1);
    const raceKey = randomUUID();
    const results = await Promise.all([
      make(warden.ctx, { idempotencyKey: raceKey }),
      make(warden.ctx, { idempotencyKey: raceKey }),
    ]);
    expect(results[0]!.taskId).toBe(results[1]!.taskId);
    expect(results.filter((r) => r.created)).toHaveLength(1);
  });

  // AC12
  it("is refused for maintenance, a resident and an accountant (FORBIDDEN)", async () => {
    const resident = await newResidentAccount(site.org, site.p1);
    const accountant = await newStaff(site.org, "accountant", "all");
    for (const ctx of [plumber.ctx, resident.ctx, accountant.ctx]) {
      expect(await codeOf(make(ctx))).toBe("FORBIDDEN");
    }
  });
});

describe("updateTask (AC12)", () => {
  // AC12
  it("the assignee marks it done; they can't edit or cancel it", async () => {
    const { taskId } = await make();
    expect(await codeOf(updateTask(plumber.ctx, { taskId, action: "cancel" }, deps))).toBe(
      "FORBIDDEN",
    );
    expect(
      await codeOf(updateTask(plumber.ctx, { taskId, action: "edit", title: "Mine now" }, deps)),
    ).toBe("FORBIDDEN");
    const done = await updateTask(plumber.ctx, { taskId, action: "done" }, deps);
    expect(done).toMatchObject({ status: "done", changed: true });
    expect(await auditCount(site.org.orgId, "task.updated", taskId)).toBe(1);
    // A retry changes nothing.
    expect((await updateTask(plumber.ctx, { taskId, action: "done" }, deps)).changed).toBe(false);
    expect(await auditCount(site.org.orgId, "task.updated", taskId)).toBe(1);
    // It is no longer open: no edit, no cancel.
    expect(await codeOf(updateTask(warden.ctx, { taskId, action: "cancel" }, deps))).toBe(
      "INVALID_TRANSITION",
    );
  });

  // AC12
  it("a triage role edits, reassigns and cancels an open task", async () => {
    const { taskId } = await make();
    const edit = await updateTask(
      warden.ctx,
      {
        taskId,
        action: "edit",
        title: "Service both geysers",
        dueOn: "2026-12-12",
        assigneeMembershipId: other.membershipId,
      },
      deps,
    );
    expect(edit.changed).toBe(true);
    const row = (await listTasks(warden.ctx, {}, deps)).tasks.find((t) => t.id === taskId);
    expect(row).toMatchObject({
      title: "Service both geysers",
      dueOn: "2026-12-12",
      assigneeMembershipId: other.membershipId,
    });
    expect(
      await codeOf(
        updateTask(
          warden.ctx,
          { taskId, action: "edit", assigneeMembershipId: elsewhere.membershipId },
          deps,
        ),
      ),
    ).toBe("ASSIGNEE_NOT_ELIGIBLE");
    expect((await updateTask(warden.ctx, { taskId, action: "cancel" }, deps)).status).toBe(
      "cancelled",
    );
    expect(await codeOf(updateTask(plumber.ctx, { taskId, action: "done" }, deps))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(updateTask(warden.ctx, { taskId, action: "done" }, deps))).toBe(
      "INVALID_TRANSITION",
    );
  });

  // AC12
  it("never writes the title or details into the audit row", async () => {
    const { taskId } = await make(warden.ctx, {
      title: "Private-title-xyz",
      details: "Private-details-xyz",
    });
    await updateTask(warden.ctx, { taskId, action: "cancel" }, deps);
    const { rows } = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ text: string }>(
          sql`select (coalesce(before::text, '') || coalesce(after::text, '')) as text
                from audit_log where entity_id = ${taskId}`,
        ),
      database,
    );
    expect(rows.length).toBe(2);
    for (const row of rows) expect(row.text).not.toContain("Private-");
  });
});

describe("overdue and the lists (AC12, AC8)", () => {
  // AC12: due 10 Dec, the property's calendar is Asia/Kolkata.
  it("shows a task as overdue once its due date has passed in the property's time zone", async () => {
    const local = fakeClock("2026-12-10T18:00:00Z"); // 23:30 on the 10th in India
    const d = { ...maintenanceDeps, clock: local };
    const solo = await newStaff(site.org, "maintenance", [site.p1]);
    const { taskId } = await createTask(
      warden.ctx,
      {
        propertyId: site.p1,
        title: "Fix the door",
        assigneeMembershipId: solo.membershipId,
        dueOn: "2026-12-10",
        idempotencyKey: randomUUID(),
      },
      d,
    );
    const overdue = async () =>
      (await listTasks(solo.ctx, {}, d)).tasks.find((t) => t.id === taskId)!.overdue;
    expect(await overdue()).toBe(false);
    local.set("2026-12-10T18:31:00Z"); // 00:01 on the 11th in India
    expect(await overdue()).toBe(true);
    await updateTask(solo.ctx, { taskId, action: "done" }, d);
    expect(
      (await listTasks(solo.ctx, { status: "done" }, d)).tasks.find((t) => t.id === taskId)!
        .overdue,
    ).toBe(false);
  });

  // AC12
  it("lists the earliest due date first", async () => {
    const solo = await newStaff(site.org, "maintenance", [site.p1]);
    for (const dueOn of ["2026-12-20", "2026-12-01", "2026-12-10"]) {
      await make(warden.ctx, { assigneeMembershipId: solo.membershipId, dueOn });
    }
    const page = await listTasks(solo.ctx, {}, deps);
    expect(page.tasks.map((t) => t.dueOn)).toEqual(["2026-12-01", "2026-12-10", "2026-12-20"]);
  });

  // AC8
  it("shows maintenance only their own tasks, and another's task is NOT_FOUND", async () => {
    const mine = (await make(warden.ctx, { assigneeMembershipId: other.membershipId })).taskId;
    const theirs = (await make(warden.ctx, { assigneeMembershipId: plumber.membershipId })).taskId;
    const listed = (await listTasks(other.ctx, { status: "all" }, deps)).tasks.map((t) => t.id);
    expect(listed).toContain(mine);
    expect(listed).not.toContain(theirs);
    expect(await codeOf(updateTask(other.ctx, { taskId: theirs, action: "done" }, deps))).toBe(
      "NOT_FOUND",
    );
    // A maintenance member sees no ticket title through a task.
    const { ticketId } = await raise(
      warden.ctx,
      { propertyId: site.p1, title: "Private ticket" },
      deps,
    );
    await make(warden.ctx, { assigneeMembershipId: other.membershipId, ticketId });
    const withTicket = (await listTasks(other.ctx, {}, deps)).tasks.find(
      (t) => t.ticketId !== null,
    );
    expect(withTicket).toBeUndefined();
  });

  // AC9, AC13
  it("refuses a resident (FORBIDDEN) for every task read, and a lapsed plan blocks writes but not reads", async () => {
    const resident = await newResidentAccount(site.org, site.p1);
    expect(await codeOf(listTasks(resident.ctx, {}, deps))).toBe("FORBIDDEN");
    expect(
      await codeOf(updateTask(resident.ctx, { taskId: randomUUID(), action: "done" }, deps)),
    ).toBe("FORBIDDEN");

    const lapsed = await newSite("taskslapsed");
    const w = await newStaff(lapsed.org, "warden", "all");
    const m = await newStaff(lapsed.org, "maintenance", "all");
    const { taskId } = await createTask(
      w.ctx,
      {
        propertyId: lapsed.p1,
        title: "Before the lapse",
        assigneeMembershipId: m.membershipId,
        dueOn: "2026-12-10",
        idempotencyKey: randomUUID(),
      },
      deps,
    );
    await setSubscription(lapsed.org, { status: "read_only" });
    const wRo = await newStaff(lapsed.org, "warden", "all");
    const mRo = await newStaff(lapsed.org, "maintenance", "all");
    expect(await codeOf(updateTask(mRo.ctx, { taskId, action: "done" }, deps))).toBe(
      "ORG_READ_ONLY",
    );
    expect(
      await codeOf(
        createTask(
          wRo.ctx,
          {
            propertyId: lapsed.p1,
            title: "After",
            assigneeMembershipId: m.membershipId,
            dueOn: "2026-12-10",
            idempotencyKey: randomUUID(),
          },
          deps,
        ),
      ),
    ).toBe("ORG_READ_ONLY");
    expect((await listTasks(wRo.ctx, {}, deps)).tasks.map((t) => t.id)).toContain(taskId);
  });
});
