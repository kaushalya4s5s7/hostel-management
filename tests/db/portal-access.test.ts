import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { withTenant } from "@/server/db/tenant";
import { getOwnInvoice, listOwnInvoices } from "@/server/billing";
import { authorize } from "@/server/identity/authorize";
import { resolvePortalCtx, type Ctx } from "@/server/identity/ctx";
import { listInbox, markNotificationsRead } from "@/server/communications";
import { getTicket, listTickets } from "@/server/maintenance/tickets";
import {
  authorizeTicketPhotoDownload,
  requestTicketPhotoUpload,
} from "@/server/maintenance/photos";
import { confirmResolution, reopenTicket } from "@/server/maintenance/workflow";
import { authorizeDownload } from "@/server/residents/documents";
import { getOwnResident, saveOnboardingStep, updateOwnProfile } from "@/server/residents";
import { lastStayProperty } from "@/server/residents/portal-access";
import { invoicePdfUrl } from "@/server/billing";
import { placeStay } from "../support/billing";
import { billDeps } from "../support/billing";
import { database, pool, setSubscription } from "../support/inventory";
import {
  maintenanceDeps,
  newResidentAccount,
  newSite,
  raise,
  setTicket,
  type Site,
} from "../support/maintenance";

/**
 * The portal access phases against the real database (resident-portal-01, F15.2, ADR-029): the
 * phase from real rows with a fake clock, what a former resident may still do, what an ended
 * one may not, and the read-only organisation's precedence.
 */
afterAll(() => pool.end());

let site: Site;

beforeAll(async () => {
  site = await newSite("portalaccess");
  // The fake clocks below run in 2027+: the organisation must not lapse into read-only by then.
  await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
});

const orgId = () => site.org.orgId;

/** The error a call rejects with (fails the test when it resolves). */
async function errorOf(call: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await call();
  } catch (caught) {
    return caught as { code: string; message: string };
  }
  throw new Error("expected the call to be refused");
}

/** The portal context of a user at a given instant, as getPortalCtx builds it. */
async function portalAt(userId: string, at: string): Promise<Ctx> {
  const result = await resolvePortalCtx(
    database,
    {
      sessionId: `s-${userId}`,
      userId,
      name: userId,
      email: `${userId}@maintenance.example`,
      emailVerified: true,
      twoFactorEnabled: false,
      activeMembershipId: null,
    },
    { clock: fakeClock(at) },
  );
  if (result.status !== "ok") throw new Error("no portal ctx");
  return result.ctx;
}

async function setStatus(residentId: string, status: string) {
  await withTenant(
    { orgId: orgId() },
    (tx) => tx.execute(sql`update residents set status = ${status} where id = ${residentId}`),
    database,
  );
}

async function setRetention(days: number) {
  await withTenant(
    { orgId: orgId() },
    (tx) =>
      tx.execute(
        sql`update properties set checkout_retention_days = ${days} where id = ${site.p1}`,
      ),
    database,
  );
}

/** A resident who stayed [2027-01-01, 2027-01-31) in bed 1 of P1 and is checked out. */
async function checkedOutResident(bed: string, name = "Former Resident") {
  const account = await newResidentAccount(site.org, site.p1, name);
  const { stayId } = await placeStay(site.org, {
    propertyId: site.p1,
    bedId: bed,
    residentId: account.residentId,
    from: "2027-01-01",
    to: "2027-01-31",
  });
  await setStatus(account.residentId, "checked_out");
  return { ...account, stayId };
}

async function counts() {
  const { rows } = await withTenant(
    { orgId: orgId() },
    (tx) =>
      tx.execute<{ tickets: number; audits: number; residents_updated: string }>(
        sql`select (select count(*)::int from tickets) as tickets,
                   (select count(*)::int from audit_log) as audits,
                   (select string_agg(updated_at::text, ',' order by id) from residents)
                     as residents_updated`,
      ),
    database,
  );
  return rows[0]!;
}

describe("the access phase from real rows (AC2)", () => {
  // AC2
  it("is current for prospect, active and notice residents and for a membership without a record", async () => {
    for (const status of ["prospect", "active", "notice"]) {
      const account = await newResidentAccount(site.org, site.p1, `Phase ${status}`);
      await setStatus(account.residentId, status);
      const ctx = await portalAt(account.userId, "2030-06-01T10:00:00Z");
      expect(ctx.portalAccess).toBe("current");
    }
    // A membership whose invitation hasn't linked a record.
    const account = await newResidentAccount(site.org, site.p1, "Unlinked");
    await withTenant(
      { orgId: orgId() },
      (tx) => tx.execute(sql`update residents set user_id = null where id = ${account.residentId}`),
      database,
    );
    expect((await portalAt(account.userId, "2030-06-01T10:00:00Z")).portalAccess).toBe("current");
  });

  // AC2
  it("is former through 30 Apr and ended from 1 May, and follows a changed retention", async () => {
    await setRetention(90);
    const former = await checkedOutResident(site.bed1);
    const during = await portalAt(former.userId, "2027-04-30T10:00:00Z");
    expect(during).toMatchObject({
      portalAccess: "former",
      portalExitDate: "2027-01-31",
      portalAccessUntil: "2027-05-01",
      portalPropertyId: site.p1,
    });
    expect((await portalAt(former.userId, "2027-05-01T10:00:00Z")).portalAccess).toBe("ended");

    await setRetention(200);
    expect((await portalAt(former.userId, "2027-05-01T10:00:00Z")).portalAccess).toBe("former");
    await setRetention(0);
    expect((await portalAt(former.userId, "2027-01-31T10:00:00Z")).portalAccess).toBe("ended");
    await setRetention(90);
  });

  // AC2
  it("is current again when a checked-out resident is given a new active stay", async () => {
    const again = await checkedOutResident(site.bed2, "Returning Resident");
    expect((await portalAt(again.userId, "2027-02-10T10:00:00Z")).portalAccess).toBe("former");
    await placeStay(site.org, {
      propertyId: site.p1,
      bedId: site.bed2,
      residentId: again.residentId,
      from: "2027-02-05",
    });
    await setStatus(again.residentId, "active");
    expect((await portalAt(again.userId, "2027-02-10T10:00:00Z")).portalAccess).toBe("current");
  });

  // AC2
  it("is ended when checked out without an ended stay", async () => {
    const lost = await newResidentAccount(site.org, site.p1, "No Stay");
    await setStatus(lost.residentId, "checked_out");
    expect((await portalAt(lost.userId, "2027-02-10T10:00:00Z")).portalAccess).toBe("ended");
  });

  it("gives the access-ended page the last property (with its office contacts)", async () => {
    const former = await checkedOutResident(site.bed1, "Ended Page");
    const ctx = await portalAt(former.userId, "2028-01-01T10:00:00Z");
    expect(ctx.portalAccess).toBe("ended");
    expect(await lastStayProperty(ctx, { database })).toMatchObject({
      propertyName: expect.stringContaining("House"),
      address: "1 Test Road",
    });
  });
});

describe("a former resident (AC3)", () => {
  let account: Awaited<ReturnType<typeof checkedOutResident>>;
  let former: Ctx;
  let ticketId: string;

  beforeAll(async () => {
    // A complaint raised while they still lived here, resolved since.
    const current = await newResidentAccount(site.org, site.p1, "Complaining Former");
    ticketId = (await raise(current.ctx, { propertyId: site.p1 })).ticketId;
    await setTicket(orgId(), ticketId, { status: "resolved", resolvedAt: new Date() });
    await placeStay(site.org, {
      propertyId: site.p1,
      bedId: site.bed2,
      residentId: current.residentId,
      from: "2026-12-01",
      to: "2027-01-31",
    });
    await setStatus(current.residentId, "checked_out");
    account = { ...current, stayId: "" };
    former = await portalAt(current.userId, "2027-02-10T10:00:00Z");
  });

  // AC3
  it("reads their records with the former phase on the context", async () => {
    expect(former.portalAccess).toBe("former");
    expect(
      (await getOwnResident(former, { residentId: account.residentId }, { database })).id,
    ).toBe(account.residentId);
    expect((await listTickets(former, { status: "all" }, maintenanceDeps)).tickets).toHaveLength(1);
    expect((await getTicket(former, { ticketId }, maintenanceDeps)).id).toBe(ticketId);
    expect(await listOwnInvoices(former, billDeps())).toEqual([]);
    expect(
      await listInbox(former, {}, { database, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } }),
    ).toBeDefined();
  });

  // AC3
  it("is refused every other write with the former message, and nothing is written", async () => {
    const before = await counts();
    const refused = async (call: () => Promise<unknown>) => {
      const error = await errorOf(call);
      expect(error.code).toBe("FORBIDDEN");
      expect(error.message).toBe("Your stay has ended, so this is read-only.");
    };
    await refused(() => raise(former, { propertyId: site.p1 }));
    await refused(() =>
      confirmResolution(former, { ticketId, fromStatus: "resolved" }, maintenanceDeps),
    );
    await refused(() =>
      reopenTicket(
        former,
        { ticketId, fromStatus: "resolved", reason: "Still leaking" },
        maintenanceDeps,
      ),
    );
    await refused(() =>
      requestTicketPhotoUpload(
        former,
        { ticketId, fileName: "a.png", contentType: "image/png", sizeBytes: 100 },
        maintenanceDeps,
      ),
    );
    await refused(() =>
      updateOwnProfile(
        former,
        { residentId: account.residentId, phone: "9812345678" },
        { database },
      ),
    );
    await refused(() =>
      saveOnboardingStep(
        former,
        { residentId: account.residentId, step: 3, rulesAccepted: true },
        { database },
      ),
    );
    expect(await counts()).toEqual(before);
  });

  // AC3
  it("may still pay and dispute, and mark notifications read", async () => {
    expect(authorize(former, "payment.record")).toBe("own");
    expect(authorize(former, "checkout.manage")).toBe("own");
    await expect(
      markNotificationsRead(
        former,
        { all: true },
        { database, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
      ),
    ).resolves.toBeDefined();
  });
});

describe("an ended resident (AC4)", () => {
  // AC4
  it("gets NOT_FOUND for every service and route target, with the unknown-id message", async () => {
    const gone = await checkedOutResident(site.bed1, "Ended Resident");
    const ctx = await portalAt(gone.userId, "2028-06-01T10:00:00Z");
    expect(ctx.portalAccess).toBe("ended");
    const unknown = randomUUID();
    const messageOf = async (call: () => Promise<unknown>) => {
      const error = await errorOf(call);
      expect(error.code).toBe("NOT_FOUND");
      return error.message;
    };
    const reference = await messageOf(() => authorizeDownload(ctx, unknown, { database }));
    const calls: (() => Promise<unknown>)[] = [
      () => authorizeDownload(ctx, gone.residentId, { database }),
      () => invoicePdfUrl(ctx, { invoiceId: unknown }, { database }),
      () => getOwnInvoice(ctx, { invoiceId: unknown }, billDeps()),
      () => authorizeTicketPhotoDownload(ctx, unknown, maintenanceDeps),
      () => getTicket(ctx, { ticketId: unknown }, maintenanceDeps),
      () => listTickets(ctx, { status: "all" }, maintenanceDeps),
      () => getOwnResident(ctx, { residentId: gone.residentId }, { database }),
      () => raise(ctx, { propertyId: site.p1 }),
      () =>
        updateOwnProfile(ctx, { residentId: gone.residentId, phone: "9812345678" }, { database }),
      () =>
        saveOnboardingStep(
          ctx,
          { residentId: gone.residentId, step: 3, rulesAccepted: true },
          { database },
        ),
      () => markNotificationsRead(ctx, { all: true }, { database }),
    ];
    const before = await counts();
    for (const call of calls) expect(await messageOf(call)).toBe(reference);
    expect(await counts()).toEqual(before);
  });
});

describe("read-only and closed organisations (AC5)", () => {
  // AC5
  it("answers ORG_READ_ONLY to a current resident's writes while the portal reads", async () => {
    const current = await newResidentAccount(site.org, site.p1, "Read Only Current");
    await setSubscription(site.org, { status: "read_only" });
    try {
      const ctx = await portalAt(current.userId, "2026-12-07T10:00:00Z");
      expect(ctx.subscriptionStatus).toBe("read_only");
      expect((await getOwnResident(ctx, { residentId: current.residentId }, { database })).id).toBe(
        current.residentId,
      );
      for (const call of [
        () => raise(ctx, { propertyId: site.p1 }),
        () =>
          updateOwnProfile(
            ctx,
            { residentId: current.residentId, phone: "9812345678" },
            { database },
          ),
        async () => authorize(ctx, "payment.record"),
      ]) {
        expect((await errorOf(call)).code).toBe("ORG_READ_ONLY");
      }
    } finally {
      await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
    }
  });

  // AC5
  it("answers a former resident ORG_READ_ONLY, not the former message, and also in a closed organisation", async () => {
    const gone = await checkedOutResident(site.bed1, "Read Only Former");
    for (const status of ["read_only", "closed"] as const) {
      await setSubscription(site.org, { status });
      try {
        const ctx = await portalAt(gone.userId, "2027-02-10T10:00:00Z");
        expect(ctx.portalAccess).toBe("former");
        const error = await errorOf(() => raise(ctx, { propertyId: site.p1 }));
        expect(error.code).toBe("ORG_READ_ONLY");
        expect(() => authorize(ctx, "payment.record")).toThrowError(
          expect.objectContaining({ code: "ORG_READ_ONLY" }),
        );
        // Reads still work.
        await expect(
          getOwnResident(ctx, { residentId: gone.residentId }, { database }),
        ).resolves.toBeDefined();
      } finally {
        await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
      }
    }
  });
});
