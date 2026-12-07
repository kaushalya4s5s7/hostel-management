import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  addStayCharge,
  getInvoice,
  getResidentBilling,
  getRun,
  listBillingProperties,
  listChargeTemplates,
  listInvoices,
  listLatestRuns,
  upsertChargeTemplate,
} from "@/server/billing";
import { roleAllows } from "@/server/identity/permissions";
import { moreBeds } from "../support/allocation";
import {
  addProperty,
  billDeps,
  billingSite,
  clockOn,
  codeOf,
  invoicesOf,
  placeStay,
  runCycle,
} from "../support/billing";
import { newStaff, pool } from "../support/inventory";

/**
 * Reads and scope (billing-07, AC22): the invoice list's filters, page size and stable order, a
 * bad filter, what an accountant scoped to one property sees, the resident panel's data, and the
 * 403 of every `/billing` page for roles without its permission.
 */
afterAll(() => pool.end());

const deps = () => billDeps(clockOn("2027-01-20"));

describe("the invoice list (AC22)", () => {
  // AC22
  it("filters by property, period, kind, status and resident, 20 to a page, in a stable order", async () => {
    const site = await billingSite("reads-list", { beds: 20 });
    const extra = await moreBeds(site.org, {
      propertyId: site.propertyId,
      roomTypeId: site.roomTypeId,
    });
    const beds = [...site.bedIds, ...extra];
    const annexe = await addProperty(site, "BIL2");
    const people: { residentId: string }[] = [];
    for (let i = 0; i < 25; i += 1) {
      people.push(
        await placeStay(site.org, {
          propertyId: site.propertyId,
          bedId: beds[i]!,
          from: "2027-01-01",
          depositPaise: i === 0 ? 100_000 : 0,
        }),
      );
    }
    const elsewhere = await placeStay(site.org, {
      propertyId: annexe.propertyId,
      bedId: annexe.bedIds[0]!,
      from: "2027-01-01",
    });
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    await runCycle(
      site.org,
      site.org.ownerCtx,
      annexe.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const ctx = site.org.ownerCtx;

    // 26 cycle invoices and one deposit: 27 in all. 20 to a page, a second page of 7.
    const first = await listInvoices(ctx, {}, deps());
    const second = await listInvoices(ctx, { page: 2 }, deps());
    expect(first.total).toBe(27);
    expect([first.invoices.length, second.invoices.length, first.pageSize]).toEqual([20, 7, 20]);
    const ids = [...first.invoices, ...second.invoices].map((i) => i.id);
    expect(new Set(ids).size).toBe(27);
    // Stable: the same call returns the same order.
    expect((await listInvoices(ctx, {}, deps())).invoices.map((i) => i.id)).toEqual(
      first.invoices.map((i) => i.id),
    );
    expect((await listInvoices(ctx, { page: 3 }, deps())).invoices).toEqual([]);

    expect(
      (await listInvoices(ctx, { propertyId: annexe.propertyId }, deps())).invoices.map(
        (i) => i.residentId,
      ),
    ).toEqual([elsewhere.residentId]);
    expect((await listInvoices(ctx, { kind: "deposit" }, deps())).total).toBe(1);
    expect((await listInvoices(ctx, { kind: "adjustment" }, deps())).total).toBe(0);
    expect((await listInvoices(ctx, { status: "void" }, deps())).total).toBe(0);
    expect(
      (await listInvoices(ctx, { status: "issued", periodStart: "2027-01-01" }, deps())).total,
    ).toBe(26);
    expect((await listInvoices(ctx, { periodStart: "2027-02-01" }, deps())).total).toBe(0);
    expect(
      (await listInvoices(ctx, { residentId: people[3]!.residentId }, deps())).invoices.map(
        (i) => i.residentId,
      ),
    ).toEqual([people[3]!.residentId]);
    // A name matches anywhere in it, in any case.
    const [row] = (
      await listInvoices(ctx, { residentId: people[0]!.residentId, kind: "cycle" }, deps())
    ).invoices;
    // From the third letter to the end, so the part includes the name's unique number: a part
    // every test name shares ("sident") matched more than a page and the resident could fall on
    // page 2 (retro R75).
    const part = row!.residentName.slice(2).toUpperCase();
    expect(
      (await listInvoices(ctx, { resident: part }, deps())).invoices.some(
        (i) => i.residentId === people[0]!.residentId,
      ),
    ).toBe(true);
    expect((await listInvoices(ctx, { resident: "no-such-person-xyz" }, deps())).total).toBe(0);
  });

  // AC22
  it("refuses a malformed filter as VALIDATION_FAILED", async () => {
    const site = await billingSite("reads-bad", { beds: 1 });
    const ctx = site.org.ownerCtx;
    for (const bad of [
      { propertyId: "not-a-uuid" },
      { periodStart: "soon" },
      { periodStart: "2027-02-30" },
      { kind: "rent" },
      { status: "paid-ish" },
      { page: 0 },
      { page: 1.5 },
      { residentId: "x" },
      { resident: "x".repeat(81) },
    ]) {
      expect([JSON.stringify(bad), await codeOf(listInvoices(ctx, bad as never, deps()))]).toEqual([
        JSON.stringify(bad),
        "VALIDATION_FAILED",
      ]);
    }
  });
});

describe("an accountant scoped to one property (AC22)", () => {
  // AC22
  it("sees none of the other property's invoices, runs or templates, and gets NOT_FOUND on their ids", async () => {
    const site = await billingSite("reads-scope", { beds: 2 });
    const annexe = await addProperty(site, "BIL2");
    const here = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
    });
    const there = await placeStay(site.org, {
      propertyId: annexe.propertyId,
      bedId: annexe.bedIds[0]!,
      from: "2027-01-01",
    });
    const hereRun = await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const thereRun = await runCycle(
      site.org,
      site.org.ownerCtx,
      annexe.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const owner = site.org.ownerCtx;
    const templateThere = (
      await upsertChargeTemplate(
        owner,
        { propertyId: annexe.propertyId, name: "Elsewhere fee", kind: "fee", monthlyPaise: 100 },
        deps(),
      )
    ).templateId;
    const chargeThere = (
      await addStayCharge(
        owner,
        {
          stayId: there.stayId,
          templateId: templateThere,
          effectiveFrom: "2027-02-01",
          idempotencyKey: randomUUID(),
        },
        deps(),
      )
    ).stayChargeId;
    const invoiceThere = (await invoicesOf(site.org, there.residentId))[0]!;
    const accountant = await newStaff(site.org, "accountant", [site.propertyId]);

    const page = await listInvoices(accountant.ctx, {}, deps());
    expect(page.invoices.map((i) => i.residentId)).toEqual([here.residentId]);
    expect((await listLatestRuns(accountant.ctx, deps())).map((r) => r.propertyId)).toEqual([
      site.propertyId,
    ]);
    expect((await listBillingProperties(accountant.ctx, deps())).map((p) => p.id)).toEqual([
      site.propertyId,
    ]);
    expect((await listChargeTemplates(accountant.ctx, deps())).map((t) => t.id)).toEqual([]);
    // The owner sees both.
    expect((await listInvoices(owner, {}, deps())).total).toBe(2);

    expect(await codeOf(getInvoice(accountant.ctx, { invoiceId: invoiceThere.id }, deps()))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(getRun(accountant.ctx, { runId: thereRun.runId }, deps()))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(getRun(accountant.ctx, { runId: hereRun.runId }, deps()))).toBe("ok");
    // The run page formats its times: createdAt is a real Date.
    const run = await getRun(accountant.ctx, { runId: hereRun.runId }, deps());
    expect(run.createdAt).toBeInstanceOf(Date);
    expect((await listLatestRuns(accountant.ctx, deps()))[0]!.createdAt).toBeInstanceOf(Date);
    // A filter for the other property finds nothing rather than leaking it.
    expect(
      (await listInvoices(accountant.ctx, { propertyId: annexe.propertyId }, deps())).total,
    ).toBe(0);
    // The stay charge and the stay of the other property: not found through the resident panel's reads.
    const billing = await getResidentBilling(
      accountant.ctx,
      { residentId: there.residentId },
      deps(),
    );
    expect(billing.stays).toEqual([]);
    expect(billing.invoices).toEqual([]);
    expect(JSON.stringify(billing)).not.toContain(chargeThere);
  });
});

describe("the resident page's Billing panel (AC22)", () => {
  // AC22
  it("shows the charges and invoices to ledger.view holders, with edit controls for billing.configure", async () => {
    const site = await billingSite("reads-panel", { beds: 2 });
    const { stayId, residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
    });
    await addStayCharge(
      site.org.ownerCtx,
      {
        stayId,
        kind: "fee",
        description: "Food",
        monthlyPaise: 150_000,
        effectiveFrom: "2027-02-01",
        idempotencyKey: randomUUID(),
      },
      deps(),
    );
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    for (const role of ["owner", "admin", "accountant"] as const) {
      const staff =
        role === "owner" ? { ctx: site.org.ownerCtx } : await newStaff(site.org, role, "all");
      const panel = await getResidentBilling(staff.ctx, { residentId }, deps());
      expect(panel.stays).toHaveLength(1);
      expect(panel.stays[0]!.charges.map((c) => c.description)).toEqual(["Food"]);
      expect(panel.stays[0]!.billedThrough).toBe("2027-02-01");
      expect(panel.invoices).toHaveLength(1);
      expect(panel.can.configure).toBe(roleAllows(role, "billing.configure"));
    }
    // A warden, maintenance and a resident are refused the whole panel.
    for (const role of ["warden", "maintenance"] as const) {
      const staff = await newStaff(site.org, role, "all");
      expect(await codeOf(getResidentBilling(staff.ctx, { residentId }, deps()))).toBe("FORBIDDEN");
    }
    expect(
      await codeOf(getResidentBilling(site.org.ownerCtx, { residentId: "nope" }, deps())),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(getResidentBilling(site.org.ownerCtx, { residentId: randomUUID() }, deps())),
    ).toBe("NOT_FOUND");
  });
});

describe("the billing pages (AC22)", () => {
  /** Every page file under /billing with the permission it checks before it renders anything. */
  const PAGES: Record<string, string> = {
    "billing/page.tsx": "ledger.view",
    "billing/runs/[runId]/page.tsx": "ledger.view",
    "billing/invoices/[invoiceId]/page.tsx": "ledger.view",
    "billing/invoices/new/page.tsx": "billing.invoice",
    "billing/approvals/page.tsx": "billing.adjust",
    "billing/settings/page.tsx": "billing.configure",
    // communications part 2
    "billing/reminders/page.tsx": "ledger.view",
  };
  const root = join(process.cwd(), "src/app/o/[orgSlug]");

  function pageFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) return pageFiles(path);
      return entry === "page.tsx" ? [path] : [];
    });
  }

  // AC22
  it("has a page guard for every billing page: the 403 page (forbidden()) for a role without the permission", () => {
    const found = pageFiles(join(root, "billing")).map((file) => file.slice(root.length + 1));
    expect(found.sort()).toEqual(Object.keys(PAGES).sort());
    for (const [page, permission] of Object.entries(PAGES)) {
      const source = readFileSync(join(root, page), "utf8");
      expect([page, source.includes(`roleAllows(ctx.role, "${permission}")`)]).toEqual([
        page,
        true,
      ]);
      expect([page, source.includes("forbidden()")]).toEqual([page, true]);
    }
  });

  // AC22
  it("gives a warden and maintenance none of those permissions, so each page is a 403 for them", () => {
    for (const permission of new Set(Object.values(PAGES))) {
      for (const role of ["warden", "maintenance"] as const) {
        expect([role, permission, roleAllows(role, permission as never)]).toEqual([
          role,
          permission,
          false,
        ]);
      }
    }
    // And the same permissions are what the owner and accountant hold.
    for (const permission of new Set(Object.values(PAGES))) {
      expect(roleAllows("owner", permission as never)).toBe(true);
      expect(roleAllows("accountant", permission as never)).toBe(true);
    }
  });
});
