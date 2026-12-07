import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { managementNav } from "@/components/shell/nav-items";
import { authorize } from "@/server/identity/authorize";
import { roleAllows } from "@/server/identity";
import { commandCentre, listOverdue, listTickets } from "@/server/reports";
import { codeOf, newStaff, pool, type Org, type Role } from "../support/inventory";
import {
  addInvoice,
  addTicket,
  newProperty,
  placeStay,
  reportDeps,
  reportOrg,
  supportCtx,
} from "../support/reports";

/**
 * Who sees which metric (dashboard-and-reports-02, AC8): each metric needs `report.operations`
 * plus the read permission of its data, so a warden never sees money and an accountant never
 * sees ticket details. Every Reports page carries a `forbidden()` guard (source scan), and the
 * nav shows "Reports" only to roles that hold `report.operations`.
 */
afterAll(() => pool.end());

describe("the command centre per role (AC8)", () => {
  let org: Org;

  beforeAll(async () => {
    org = await reportOrg("roles");
    const property = await newProperty(org, "RL-1", 4);
    const { residentId } = await placeStay(org, {
      propertyId: property.propertyId,
      bedId: property.bedIds[0]!,
      from: "2027-01-01",
    });
    await addInvoice(org, {
      propertyId: property.propertyId,
      residentId,
      number: "INV-R1",
      dueDate: "2027-01-02",
      totalPaise: 100_000,
    });
    await addTicket(org, { propertyId: property.propertyId });
  });

  const ALL = ["arrivals", "departures", "occupancy", "overdue", "tickets", "vacancy"];

  async function metricsOf(ctx: Parameters<typeof commandCentre>[0]) {
    const centre = await commandCentre(ctx, {}, reportDeps());
    return Object.keys(centre.metrics).sort();
  }

  // AC8
  it.each([
    ["owner", ALL],
    ["admin", ALL],
    ["warden", ["arrivals", "departures", "occupancy", "tickets", "vacancy"]],
    ["accountant", ["arrivals", "departures", "occupancy", "overdue", "vacancy"]],
    ["maintenance", []],
  ] as [Role, string[]][])("gives %s exactly its metrics", async (role, expected) => {
    const staff = role === "owner" ? { ctx: org.ownerCtx } : await newStaff(org, role);
    expect(await metricsOf(staff.ctx)).toEqual(expected);
  });

  // AC8
  it("gives a support operator with a grant the permitted metrics, never tickets", async () => {
    const operator = await supportCtx(org);
    expect(await metricsOf(operator)).toEqual([
      "arrivals",
      "departures",
      "occupancy",
      "overdue",
      "vacancy",
    ]);
    expect(await codeOf(listTickets(operator, {}, reportDeps()))).toBe("FORBIDDEN");
    expect((await listOverdue(operator, {}, reportDeps())).total).toBe(1);
  });

  // AC8
  it("refuses a warden the overdue list and an accountant the tickets list", async () => {
    const warden = await newStaff(org, "warden");
    const accountant = await newStaff(org, "accountant");
    expect(await codeOf(listOverdue(warden.ctx, {}, reportDeps()))).toBe("FORBIDDEN");
    expect(await codeOf(listTickets(accountant.ctx, {}, reportDeps()))).toBe("FORBIDDEN");
    expect(() => authorize(warden.ctx, "ledger.view")).toThrow();
  });
});

describe("page guards and navigation (AC8)", () => {
  /** Each Reports page and what it must check, as written in the page's own source. */
  const PAGES: Record<string, string> = {
    "reports/page.tsx": '["report.operations"]',
    "reports/occupancy/page.tsx": "METRIC_PERMISSIONS.occupancy",
    "reports/vacancy/page.tsx": "METRIC_PERMISSIONS.vacancy",
    "reports/arrivals/page.tsx": "METRIC_PERMISSIONS.arrivals",
    "reports/departures/page.tsx": "METRIC_PERMISSIONS.departures",
    "reports/overdue/page.tsx": "METRIC_PERMISSIONS.overdue",
    "reports/tickets/page.tsx": "METRIC_PERMISSIONS.tickets",
    "reports/exports/page.tsx": '["report.export"]',
    "reports/finance/page.tsx": '["report.finance"]',
    "expenses/page.tsx": '["report.finance"]',
    "expenses/new/page.tsx": '["expense.manage"]',
  };
  const root = join(process.cwd(), "src/app/o/[orgSlug]");

  function pageFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) return pageFiles(path);
      return entry === "page.tsx" ? [path] : [];
    });
  }

  // AC8
  it("has a forbidden() guard with the right permissions on every Reports and Expenses page", () => {
    const found = [...pageFiles(join(root, "reports")), ...pageFiles(join(root, "expenses"))].map(
      (file) => file.slice(root.length + 1),
    );
    expect(found.sort()).toEqual(Object.keys(PAGES).sort());
    for (const [page, check] of Object.entries(PAGES)) {
      const source = readFileSync(join(root, page), "utf8");
      expect([page, source.includes(check)]).toEqual([page, true]);
      expect([page, source.includes("forbidden()")]).toEqual([page, true]);
    }
  });

  // AC8
  it("shows Reports and Expenses in the nav only to roles that hold their permission", () => {
    for (const role of ["owner", "admin", "warden", "accountant", "maintenance"] as const) {
      const labels = managementNav("o", (permission) => roleAllows(role, permission)).map(
        (item) => item.label,
      );
      expect([role, labels.includes("Reports")]).toEqual([role, role !== "maintenance"]);
      expect([role, labels.includes("Expenses")]).toEqual([
        role,
        role === "owner" || role === "accountant",
      ]);
    }
  });
});
