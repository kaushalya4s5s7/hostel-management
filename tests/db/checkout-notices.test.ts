import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { transferResident } from "@/server/allocation";
import { withTenant } from "@/server/db/tenant";
import {
  checkoutTiles,
  listNotices,
  noticeForStay,
  ownNotice,
  residentCheckout,
  submitNotice,
  withdrawNotice,
} from "@/server/settlement";
import { allocDeps, auditRows } from "../support/allocation";
import {
  checkedInResident,
  checkoutSite,
  clockAt,
  expectedArrival,
  holding,
  key,
  newProperty,
  noticesOfStay,
  residentStatus,
  type Site,
} from "../support/checkout";
import {
  codeOf,
  ctxOf,
  database,
  fieldErrorsOf,
  newStaff,
  pool,
  setSubscription,
} from "../support/inventory";

/**
 * Notices (checkout-and-settlement-01): AC1 (a resident gives notice, the computed exit date
 * follows the property's time zone), AC2 (rules), AC3 (the original is preserved by the
 * database), AC4 (withdrawal and the transfer guard). The exit and settlement parts of AC4 are
 * covered by tickets 02 and 03.
 */
afterAll(() => pool.end());

// 10:00 on 10 Jan 2027 in Asia/Kolkata.
const JAN_10_IST = "2027-01-10T04:30:00Z";
const deps = (clock = clockAt(JAN_10_IST)) => ({
  database,
  clock,
  limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 },
});

let site: Site;
beforeAll(async () => {
  site = await checkoutSite("notices");
});

describe("submitNotice by a resident (AC1)", () => {
  // AC1
  it("stores the notice with the clock's time, the computed exit date and the original", async () => {
    const r = await checkedInResident(site, { portal: true });
    const result = await submitNotice(
      r.portal!,
      { intendedExitDate: "2027-02-20", reason: "New job", idempotencyKey: key() },
      deps(),
    );
    expect(result).toMatchObject({ computedExitDate: "2027-02-09", existing: false });

    const [row] = await noticesOfStay(site.org, r.stayId);
    expect(row).toMatchObject({
      status: "active",
      submitted_role: "resident",
      computed_exit_date: "2027-02-09",
      intended_exit_date: "2027-02-20",
      reason: "New job",
    });
    expect(new Date(row!.submitted_at).toISOString()).toBe("2027-01-10T04:30:00.000Z");
    expect(row!.original).toEqual({
      submittedAt: "2027-01-10T04:30:00.000Z",
      submittedByUserId: row!.submitted_by,
      submittedByRole: "resident",
      intendedExitDate: "2027-02-20",
      noticeDays: 30,
      computedExitDate: "2027-02-09",
      timeZone: "Asia/Kolkata",
      reason: "New job",
    });
    expect(await residentStatus(site.org, r.residentId)).toBe("notice");

    const audit = await auditRows(site.org, "notice.submitted", result.noticeId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_role: "resident" });
  });

  // AC1
  it("is shown to staff in the Checkout list and on the resident page, with the exit date", async () => {
    const r = await checkedInResident(site, { portal: true, name: "Zebulon" });
    await submitNotice(r.portal!, { idempotencyKey: key() }, deps());
    const page = await listNotices(site.org.ownerCtx, { search: "Zebulon" }, deps());
    expect(page.notices.some((n) => n.residentId === r.residentId)).toBe(true);
    const mine = page.notices.find((n) => n.residentId === r.residentId)!;
    expect(mine.computedExitDate).toBe("2027-02-09");
    const panel = await residentCheckout(site.org.ownerCtx, { residentId: r.residentId }, deps());
    expect(panel.notice?.computedExitDate).toBe("2027-02-09");
    expect(panel.stayId).toBe(r.stayId);
    const own = await ownNotice(r.portal!, deps());
    expect(own.notice?.computedExitDate).toBe("2027-02-09");
    expect((await checkoutTiles(site.org.ownerCtx, deps())).activeNotices).toBeGreaterThan(0);
  });

  // AC1
  it("returns the first notice for a retry with the same key and refuses a new key", async () => {
    const r = await checkedInResident(site, { portal: true });
    const retryKey = key();
    const first = await submitNotice(r.portal!, { idempotencyKey: retryKey }, deps());
    const again = await submitNotice(r.portal!, { idempotencyKey: retryKey }, deps());
    expect(again).toMatchObject({ noticeId: first.noticeId, existing: true });
    expect(await noticesOfStay(site.org, r.stayId)).toHaveLength(1);
    expect(await auditRows(site.org, "notice.submitted", first.noticeId)).toHaveLength(1);
    expect(await codeOf(submitNotice(r.portal!, { idempotencyKey: key() }, deps()))).toBe(
      "NOTICE_EXISTS",
    );
    expect(await noticesOfStay(site.org, r.stayId)).toHaveLength(1);
  });

  // AC1
  it("computes the date in the property's time zone: 23:30 UTC on 9 Jan is 10 Jan in India", async () => {
    const r = await checkedInResident(site, { portal: true });
    const result = await submitNotice(
      r.portal!,
      { idempotencyKey: key() },
      deps(clockAt("2027-01-09T23:30:00Z")),
    );
    expect(result.computedExitDate).toBe("2027-02-09");
  });

  // AC1
  it("races two submissions with different keys: one notice, one NOTICE_EXISTS", async () => {
    const r = await checkedInResident(site, { portal: true });
    const settled = await Promise.allSettled([
      submitNotice(r.portal!, { idempotencyKey: key() }, deps()),
      submitNotice(r.portal!, { idempotencyKey: key() }, deps()),
    ]);
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    const failure = settled.find((s) => s.status === "rejected") as PromiseRejectedResult;
    expect(failure.reason).toMatchObject({ code: "NOTICE_EXISTS" });
    expect(await noticesOfStay(site.org, r.stayId)).toHaveLength(1);
  });
});

describe("submitNotice rules (AC2)", () => {
  // AC2
  it("refuses a hold, an expected arrival and an ended stay with INVALID_TRANSITION", async () => {
    const held = await holding(site);
    const arrival = await expectedArrival(site);
    const moved = await checkedInResident(site);
    await transferResident(
      site.org.ownerCtx,
      {
        stayId: moved.stayId,
        toBedId: site.bedIds[site.used++]!,
        reason: "Quieter room",
        idempotencyKey: key(),
      },
      allocDeps(),
    );
    for (const stayId of [held.stayId, arrival.stayId, moved.stayId]) {
      expect(
        await codeOf(
          submitNotice(
            site.org.ownerCtx,
            { stayId, reason: "On their behalf", idempotencyKey: key() },
            deps(),
          ),
        ),
      ).toBe("INVALID_TRANSITION");
      expect(await noticesOfStay(site.org, stayId)).toEqual([]);
    }
  });

  // AC2
  it("refuses an intended exit date before today and accepts one before the computed date", async () => {
    const r = await checkedInResident(site, { portal: true });
    expect(
      await fieldErrorsOf(
        submitNotice(r.portal!, { intendedExitDate: "2027-01-09", idempotencyKey: key() }, deps()),
      ),
    ).toEqual(["intendedExitDate"]);
    expect(await noticesOfStay(site.org, r.stayId)).toEqual([]);
    const accepted = await submitNotice(
      r.portal!,
      { intendedExitDate: "2027-01-20", idempotencyKey: key() },
      deps(),
    );
    expect(accepted.computedExitDate).toBe("2027-02-09");
    expect((await noticesOfStay(site.org, r.stayId))[0]).toMatchObject({
      intended_exit_date: "2027-01-20",
    });
  });

  // AC2
  it("needs a reason from staff, then records the staff member as the actor", async () => {
    const r = await checkedInResident(site);
    const warden = await newStaff(site.org, "warden");
    expect(
      await fieldErrorsOf(
        submitNotice(warden.ctx, { stayId: r.stayId, idempotencyKey: key() }, deps()),
      ),
    ).toEqual(["reason"]);
    expect(await noticesOfStay(site.org, r.stayId)).toEqual([]);
    const done = await submitNotice(
      warden.ctx,
      { stayId: r.stayId, reason: "Told me at the desk", idempotencyKey: key() },
      deps(),
    );
    const [row] = await noticesOfStay(site.org, r.stayId);
    expect(row).toMatchObject({
      id: done.noticeId,
      submitted_by: warden.userId,
      submitted_role: "warden",
      reason: "Told me at the desk",
    });
    const [audit] = await auditRows(site.org, "notice.submitted", done.noticeId);
    expect(audit).toMatchObject({ actor_role: "warden", reason: "Told me at the desk" });
    expect((await noticeForStay(warden.ctx, { stayId: r.stayId }, deps()))?.onBehalf).toBe(true);
  });

  // AC2
  it("gives today as the exit date when the property needs no notice", async () => {
    const r = await checkedInResident(site, { portal: true });
    await withTenant(
      site.org,
      (tx) => tx.execute(sql`update properties set notice_days = 0 where id = ${site.propertyId}`),
      database,
    );
    try {
      const result = await submitNotice(r.portal!, { idempotencyKey: key() }, deps());
      expect(result.computedExitDate).toBe("2027-01-10");
    } finally {
      await withTenant(
        site.org,
        (tx) =>
          tx.execute(sql`update properties set notice_days = 30 where id = ${site.propertyId}`),
        database,
      );
    }
  });
});

describe("the original notice is preserved by the database (AC3)", () => {
  let noticeId: string;
  let stayId: string;
  beforeAll(async () => {
    const r = await checkedInResident(site, { portal: true });
    stayId = r.stayId;
    noticeId = (
      await submitNotice(
        r.portal!,
        { intendedExitDate: "2027-02-12", reason: "Moving", idempotencyKey: key() },
        deps(),
      )
    ).noticeId;
  });

  const run = (statement: ReturnType<typeof sql>) =>
    withTenant(site.org, (tx) => tx.execute(statement), database);

  // AC3
  it.each([
    ["original", sql`original = '{}'::jsonb`],
    ["submitted_at", sql`submitted_at = submitted_at + interval '1 day'`],
    ["computed_exit_date", sql`computed_exit_date = computed_exit_date + 1`],
    ["intended_exit_date", sql`intended_exit_date = null`],
    ["reason", sql`reason = 'changed'`],
    ["submitted_by", sql`submitted_by = withdrawn_by`],
    ["stay_id", sql`stay_id = gen_random_uuid()`],
  ])("refuses an update of %s", async (_column, set) => {
    await expect(run(sql`update notices set ${set} where id = ${noticeId}`)).rejects.toMatchObject({
      cause: { code: expect.stringMatching(/^(42501|23503)$/) },
    });
    const [row] = await noticesOfStay(site.org, stayId);
    expect(row).toMatchObject({ computed_exit_date: "2027-02-09", reason: "Moving" });
  });

  // AC3
  it("refuses a delete", async () => {
    await expect(run(sql`delete from notices where id = ${noticeId}`)).rejects.toMatchObject({
      cause: { code: "42501" },
    });
    expect(await noticesOfStay(site.org, stayId)).toHaveLength(1);
  });

  // AC3
  it("refuses a second active notice for one stay with a unique violation", async () => {
    await expect(
      run(sql`insert into notices (org_id, property_id, stay_id, resident_id, submitted_at,
                                   submitted_by, submitted_role, computed_exit_date, original,
                                   idempotency_key)
              select org_id, property_id, stay_id, resident_id, submitted_at, submitted_by,
                     submitted_role, computed_exit_date, original, 'another-key-0001'
                from notices where id = ${noticeId}`),
    ).rejects.toMatchObject({
      cause: { code: "23505", constraint: "notices_one_active_per_stay" },
    });
  });

  // AC3
  it("lets only the status, the withdrawal fields and the completion time change, forwards", async () => {
    await expect(
      run(sql`update notices set status = 'completed' where id = ${noticeId}`),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
    await expect(
      run(sql`update notices set withdrawal_reason = 'x' where id = ${noticeId}`),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await run(
      sql`update notices set status = 'completed', completed_at = now() where id = ${noticeId}`,
    );
    await expect(
      run(sql`update notices set status = 'active' where id = ${noticeId}`),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });
});

describe("withdrawNotice (AC4)", () => {
  // AC4
  it("withdraws with a reason, keeps the original, returns the resident to active, audited", async () => {
    const r = await checkedInResident(site, { portal: true });
    const given = await submitNotice(
      r.portal!,
      { intendedExitDate: "2027-02-12", idempotencyKey: key() },
      deps(),
    );
    const [before] = await noticesOfStay(site.org, r.stayId);
    const out = await withdrawNotice(
      r.portal!,
      { noticeId: given.noticeId, reason: "Plans changed" },
      deps(clockAt("2027-01-11T04:30:00Z")),
    );
    expect(out.status).toBe("withdrawn");
    const [after] = await noticesOfStay(site.org, r.stayId);
    expect(after).toMatchObject({
      status: "withdrawn",
      withdrawal_reason: "Plans changed",
      withdrawn_by: r.portal!.userId,
    });
    expect(new Date(after!.withdrawn_at!).toISOString()).toBe("2027-01-11T04:30:00.000Z");
    expect(after!.original).toEqual(before!.original);
    expect(after!.computed_exit_date).toBe(before!.computed_exit_date);
    expect(await residentStatus(site.org, r.residentId)).toBe("active");
    expect(await auditRows(site.org, "notice.withdrawn", given.noticeId)).toHaveLength(1);
  });

  // AC4
  it("refuses a second withdrawal and one after the stay's exit", async () => {
    const r = await checkedInResident(site, { portal: true });
    const given = await submitNotice(r.portal!, { idempotencyKey: key() }, deps());
    await withdrawNotice(r.portal!, { noticeId: given.noticeId, reason: "Plans changed" }, deps());
    expect(
      await codeOf(
        withdrawNotice(r.portal!, { noticeId: given.noticeId, reason: "Again" }, deps()),
      ),
    ).toBe("INVALID_TRANSITION");

    const done = await checkedInResident(site, { portal: true });
    const second = await submitNotice(done.portal!, { idempotencyKey: key() }, deps());
    // The exit itself arrives with ticket 02; the notice's completion is what the rule reads.
    await withTenant(
      site.org,
      (tx) =>
        tx.execute(
          sql`update notices set status = 'completed', completed_at = now() where id = ${second.noticeId}`,
        ),
      database,
    );
    expect(
      await codeOf(
        withdrawNotice(done.portal!, { noticeId: second.noticeId, reason: "Too late" }, deps()),
      ),
    ).toBe("INVALID_TRANSITION");
    expect(await auditRows(site.org, "notice.withdrawn", second.noticeId)).toEqual([]);
  });

  // AC4
  it("lets staff withdraw, but a resident only a notice they gave themselves", async () => {
    const r = await checkedInResident(site, { portal: true });
    const warden = await newStaff(site.org, "warden");
    const recorded = await submitNotice(
      warden.ctx,
      { stayId: r.stayId, reason: "Phoned the desk", idempotencyKey: key() },
      deps(),
    );
    expect(
      await codeOf(
        withdrawNotice(r.portal!, { noticeId: recorded.noticeId, reason: "Not mine" }, deps()),
      ),
    ).toBe("FORBIDDEN");
    expect((await noticesOfStay(site.org, r.stayId))[0]!.status).toBe("active");
    await withdrawNotice(
      warden.ctx,
      { noticeId: recorded.noticeId, reason: "Resident changed their mind" },
      deps(),
    );
    expect((await noticesOfStay(site.org, r.stayId))[0]!.status).toBe("withdrawn");

    // Another resident's notice is not found, not forbidden.
    const mine = await checkedInResident(site, { portal: true });
    const theirs = await checkedInResident(site, { portal: true });
    const notice = await submitNotice(theirs.portal!, { idempotencyKey: key() }, deps());
    expect(
      await codeOf(
        withdrawNotice(mine.portal!, { noticeId: notice.noticeId, reason: "Mine now" }, deps()),
      ),
    ).toBe("NOT_FOUND");
  });

  // AC4
  it("gives a new notice a new timestamp and computed date after a withdrawal", async () => {
    const r = await checkedInResident(site, { portal: true });
    const first = await submitNotice(r.portal!, { idempotencyKey: key() }, deps());
    await withdrawNotice(r.portal!, { noticeId: first.noticeId, reason: "Plans changed" }, deps());
    const later = await submitNotice(
      r.portal!,
      { idempotencyKey: key() },
      deps(clockAt("2027-01-20T04:30:00Z")),
    );
    expect(later.computedExitDate).toBe("2027-02-19");
    const rows = await noticesOfStay(site.org, r.stayId);
    expect(rows.map((n) => [n.status, n.computed_exit_date])).toEqual([
      ["withdrawn", "2027-02-09"],
      ["active", "2027-02-19"],
    ]);
    expect(await residentStatus(site.org, r.residentId)).toBe("notice");
  });

  // AC4
  it("keeps a resident under notice from being transferred", async () => {
    const r = await checkedInResident(site, { portal: true });
    const target = site.bedIds[site.used++]!;
    await submitNotice(r.portal!, { idempotencyKey: key() }, deps());
    expect(
      await codeOf(
        transferResident(
          site.org.ownerCtx,
          { stayId: r.stayId, toBedId: target, reason: "Move", idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toBe("INVALID_TRANSITION");
    const [row] = await noticesOfStay(site.org, r.stayId);
    expect(row!.status).toBe("active");
  });
});

describe("who may give, withdraw and see notices", () => {
  // AC16 (the notice part; the full matrix is ticket 06)
  it("refuses maintenance everything, lets an accountant read but not write", async () => {
    const r = await checkedInResident(site, { portal: true });
    const maintenance = await newStaff(site.org, "maintenance");
    const accountant = await newStaff(site.org, "accountant");
    expect(
      await codeOf(
        submitNotice(
          maintenance.ctx,
          { stayId: r.stayId, reason: "x", idempotencyKey: key() },
          deps(),
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(await codeOf(listNotices(maintenance.ctx, {}, deps()))).toBe("FORBIDDEN");
    expect(
      await codeOf(
        submitNotice(
          accountant.ctx,
          { stayId: r.stayId, reason: "x", idempotencyKey: key() },
          deps(),
        ),
      ),
    ).toBe("FORBIDDEN");
    expect((await listNotices(accountant.ctx, {}, deps())).page).toBe(1);
    expect(await noticesOfStay(site.org, r.stayId)).toEqual([]);
  });

  // AC16
  it("hides a stay outside a warden's property scope and another resident's stay", async () => {
    const other = await newProperty(site.org, "CHK-2", 2);
    const wardenElsewhere = await newStaff(site.org, "warden", [other.propertyId]);
    const r = await checkedInResident(site, { portal: true });
    const neighbour = await checkedInResident(site, { portal: true });
    expect(
      await codeOf(
        submitNotice(
          wardenElsewhere.ctx,
          { stayId: r.stayId, reason: "x", idempotencyKey: key() },
          deps(),
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        submitNotice(r.portal!, { stayId: neighbour.stayId, idempotencyKey: key() }, deps()),
      ),
    ).toBe("NOT_FOUND");
    expect(await noticesOfStay(site.org, r.stayId)).toEqual([]);
    expect(await noticesOfStay(site.org, neighbour.stayId)).toEqual([]);
    expect((await listNotices(wardenElsewhere.ctx, { status: "all" }, deps())).total).toBe(0);
  });

  // AC16
  it("writes nothing in a read-only organisation but still shows the notices", async () => {
    const lapsed = await checkoutSite("lapsed");
    const r = await checkedInResident(lapsed, { portal: true });
    const given = await submitNotice(r.portal!, { idempotencyKey: key() }, deps());
    await setSubscription(lapsed.org, { status: "read_only" });
    // The context carries the subscription status as it was when it was built.
    const owner = await ctxOf(lapsed.org.ownerId, lapsed.org.slug);
    expect(
      await codeOf(withdrawNotice(owner, { noticeId: given.noticeId, reason: "Plans" }, deps())),
    ).toBe("ORG_READ_ONLY");
    expect(
      await codeOf(
        submitNotice(owner, { stayId: r.stayId, reason: "x", idempotencyKey: key() }, deps()),
      ),
    ).toBe("ORG_READ_ONLY");
    expect((await listNotices(owner, {}, deps())).total).toBe(1);
    expect((await noticesOfStay(lapsed.org, r.stayId))[0]!.status).toBe("active");
  });
});
