import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import type { AuthzCtx } from "@/server/identity/authorize";
import { roleAllows } from "@/server/identity";
import {
  approveSettlement,
  confirmExit,
  disputeSettlement,
  listNotices,
  listSettlements,
  prepareSettlement,
  recordRefund,
  returnSettlement,
  settlementForStay,
  stayCheckout,
  submitNotice,
  submitSettlement,
  withdrawNotice,
} from "@/server/settlement";
import { newPortalResident } from "../support/allocation";
import { codeOf, database, newStaff, pool } from "../support/inventory";
import { at, ITEMS, key, leaver, settleSite, type SettleSite } from "../support/settlement";

/**
 * Who may do what at checkout (checkout-and-settlement-06): AC16 (every role against every
 * action and page, nothing written on a refusal), AC17 (another organisation or a property outside
 * the scope is NOT_FOUND) and AC19 (a read-only or closed organisation refuses every write).
 */
afterAll(() => pool.end());

const NOW = at("2027-02-01");
let site: SettleSite;
const staff = {} as Record<string, Awaited<ReturnType<typeof newStaff>>["ctx"]>;
let resident: Awaited<ReturnType<typeof newPortalResident>>;

beforeAll(async () => {
  site = await settleSite("perm");
  for (const role of ["admin", "accountant", "maintenance"] as const) {
    staff[role] = (await newStaff(site.org, role)).ctx;
  }
  staff.owner = site.org.ownerCtx;
  staff.warden = site.warden.ctx;
  resident = await newPortalResident(site.org, "Matrix Resident");
});

async function writes(): Promise<string> {
  return withTenant(
    site.org,
    async (tx) =>
      JSON.stringify(
        (
          await tx.execute(sql`select
          (select count(*) from notices) as notices, (select count(*) from settlements) as s,
          (select count(*) from refunds) as r, (select count(*) from audit_log) as a,
          (select count(*) from ledger_transactions) as l`)
        ).rows,
      ),
    database,
  );
}

const missing = randomUUID();
type Ctx = AuthzCtx;
const ACTIONS: Record<string, { allowed: string[]; call: (ctx: Ctx) => Promise<unknown> }> = {
  submitNotice: {
    allowed: ["owner", "admin", "warden"],
    call: (ctx) =>
      submitNotice(ctx, { stayId: missing, reason: "Matrix", idempotencyKey: key() }, NOW),
  },
  withdrawNotice: {
    allowed: ["owner", "admin", "warden"],
    call: (ctx) => withdrawNotice(ctx, { noticeId: missing, reason: "Matrix" }, NOW),
  },
  prepareSettlement: {
    allowed: ["owner", "admin", "warden"],
    call: (ctx) =>
      prepareSettlement(
        ctx,
        { stayId: missing, inspection: { items: ITEMS }, deductions: [] },
        NOW,
      ),
  },
  confirmExit: {
    allowed: ["owner", "admin", "warden"],
    call: (ctx) =>
      confirmExit(ctx, { stayId: missing, keysReturned: true, idempotencyKey: key() }, NOW),
  },
  submitSettlement: {
    allowed: ["owner", "admin", "warden"],
    call: (ctx) => submitSettlement(ctx, { settlementId: missing }, NOW),
  },
  approveSettlement: {
    allowed: ["owner", "accountant"],
    call: (ctx) =>
      approveSettlement(ctx, { settlementId: missing, expectedRefundablePaise: 0 }, NOW),
  },
  returnSettlement: {
    allowed: ["owner", "accountant"],
    call: (ctx) => returnSettlement(ctx, { settlementId: missing, reason: "Matrix" }, NOW),
  },
  recordRefund: {
    allowed: ["owner", "accountant"],
    call: (ctx) =>
      recordRefund(
        ctx,
        {
          settlementId: missing,
          amountPaise: 100,
          method: "cash",
          paidOn: "2027-02-01",
          idempotencyKey: key(),
        },
        NOW,
      ),
  },
};

describe("every role against every action (AC16)", () => {
  for (const [name, action] of Object.entries(ACTIONS)) {
    // AC16
    it(`${name}: allowed roles reach the record, the rest are FORBIDDEN and write nothing`, async () => {
      const before = await writes();
      for (const role of ["owner", "admin", "warden", "accountant", "maintenance"]) {
        const code = await codeOf(action.call(staff[role]!));
        if (action.allowed.includes(role)) {
          expect(code, `${name} as ${role}`).toBe("NOT_FOUND");
        } else {
          expect(code, `${name} as ${role}`).toBe("FORBIDDEN");
        }
      }
      // A resident holds only the notice, withdraw and dispute actions.
      if (!["submitNotice", "withdrawNotice"].includes(name)) {
        expect(await codeOf(action.call(resident.ctx)), `${name} as resident`).toBe("FORBIDDEN");
      }
      expect(await writes()).toBe(before);
    });
  }

  // AC16
  it("a resident disputes only their own settlement; staff are FORBIDDEN", async () => {
    expect(
      await codeOf(disputeSettlement(resident.ctx, { settlementId: missing, reason: "x" }, NOW)),
    ).toBe("NOT_FOUND");
    for (const role of ["owner", "admin", "warden", "accountant", "maintenance"]) {
      expect(
        await codeOf(disputeSettlement(staff[role]!, { settlementId: missing, reason: "x" }, NOW)),
        role,
      ).toBe("FORBIDDEN");
    }
  });

  // AC16
  it("pages and reads: maintenance has no checkout.view, the others do", async () => {
    for (const [role, expected] of [
      ["owner", true],
      ["admin", true],
      ["warden", true],
      ["accountant", true],
      ["maintenance", false],
    ] as const) {
      expect(roleAllows(role, "checkout.view"), role).toBe(expected);
      const code = await codeOf(listNotices(staff[role]!, {}, NOW));
      expect(code === "ok", role).toBe(expected);
      const settlements = await codeOf(listSettlements(staff[role]!, {}, NOW));
      expect(settlements === "ok", role).toBe(expected);
    }
    expect(roleAllows("maintenance", "checkout.view")).toBe(false);
  });
});

describe("tenant and property isolation (AC17)", () => {
  // AC17
  it("a warden outside the property gets NOT_FOUND on its stays and sees none of them", async () => {
    const l = await leaver(site);
    const outside = (await newStaff(site.org, "warden", [])).ctx;
    expect(await codeOf(stayCheckout(outside, { stayId: l.stayId }, NOW))).toBe("NOT_FOUND");
    expect(await codeOf(settlementForStay(outside, { stayId: l.stayId }, NOW))).toBe("NOT_FOUND");
    expect(
      await codeOf(
        confirmExit(outside, { stayId: l.stayId, keysReturned: true, idempotencyKey: key() }, NOW),
      ),
    ).toBe("NOT_FOUND");
    expect((await listNotices(outside, {}, NOW)).notices).toEqual([]);
    expect((await listSettlements(outside, {}, NOW)).settlements).toEqual([]);
  });

  // AC17
  it("another organisation's owner gets NOT_FOUND on this organisation's stay", async () => {
    const other = await settleSite("perm-other", 2);
    const l = await leaver(site);
    expect(await codeOf(stayCheckout(other.org.ownerCtx, { stayId: l.stayId }, NOW))).toBe(
      "NOT_FOUND",
    );
    expect(
      await codeOf(
        prepareSettlement(
          other.org.ownerCtx,
          { stayId: l.stayId, inspection: { items: [] }, deductions: [] },
          NOW,
        ),
      ),
    ).toBe("NOT_FOUND");
  });
});

describe("read-only and closed organisations (AC19)", () => {
  for (const status of ["read_only", "closed"] as const) {
    // AC19
    it(`${status}: every checkout write is ORG_READ_ONLY and the reads still work`, async () => {
      const before = await writes();
      const lapse = <T extends Ctx>(ctx: T): T => ({ ...ctx, subscriptionStatus: status });
      for (const [name, action] of Object.entries(ACTIONS)) {
        const role = action.allowed[0]!;
        expect(await codeOf(action.call(lapse(staff[role]!))), name).toBe("ORG_READ_ONLY");
      }
      expect(
        await codeOf(
          submitNotice(lapse(resident.ctx), { reason: "x", idempotencyKey: key() }, NOW),
        ),
      ).toBe("ORG_READ_ONLY");
      expect(
        await codeOf(
          disputeSettlement(lapse(resident.ctx), { settlementId: missing, reason: "x" }, NOW),
        ),
      ).toBe("ORG_READ_ONLY");
      expect(await codeOf(listNotices(lapse(staff.owner!), {}, NOW))).toBe("ok");
      expect(await codeOf(listSettlements(lapse(staff.owner!), {}, NOW))).toBe("ok");
      expect(await writes()).toBe(before);
    });
  }
});
