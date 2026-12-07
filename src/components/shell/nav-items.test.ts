import { describe, expect, it } from "vitest";
import { ORG_ROLES, type OrgRole } from "@/lib/roles";
import { roleAllows, SUPPORT_VIEW_PERMISSIONS } from "@/server/identity";
import { isCurrent, managementNav, PORTAL_NAV, supportNavAllows } from "./nav-items";

const labels = (role: OrgRole) =>
  managementNav("sunrise-pg", (permission) => roleAllows(role, permission)).map((i) => i.label);

describe("management navigation (AC16)", () => {
  // AC16: owner/admin see Overview, Properties, Staff, Activity, Account security.
  it("owner sees every built section", () => {
    expect(labels("owner")).toEqual([
      "Overview",
      "Properties",
      "Residents",
      "Staff",
      "Activity",
      "Maintenance",
      "Billing",
      "Payments",
      "Announcements",
      "Inbox",
      "Reports",
      "Expenses",
      "Checkout",
      "Account security",
    ]);
  });

  // dashboard-and-reports: an admin sees Reports (report.operations) but not Expenses
  // (report.finance is for owner and accountant).
  it("admin sees every built section except Expenses", () => {
    expect(labels("admin")).toEqual([
      "Overview",
      "Properties",
      "Residents",
      "Staff",
      "Activity",
      "Maintenance",
      "Billing",
      "Payments",
      "Announcements",
      "Inbox",
      "Reports",
      "Checkout",
      "Account security",
    ]);
  });

  // AC16: warden, accountant and maintenance see Overview, Properties (viewing is for every
  // staff role) and Account security; nothing else is shown, not even disabled.
  it("warden sees Maintenance and Announcements with Overview, Properties, Residents and Account security", () => {
    expect(labels("warden")).toEqual([
      "Overview",
      "Properties",
      "Residents",
      "Maintenance",
      "Announcements",
      "Inbox",
      "Reports",
      "Checkout",
      "Account security",
    ]);
  });

  // AC13: an accountant has no Maintenance section.
  it("accountant sees Overview, Properties, Residents, Billing, Inbox and Account security only", () => {
    expect(labels("accountant")).toEqual([
      "Overview",
      "Properties",
      "Residents",
      "Billing",
      "Payments",
      "Inbox",
      "Reports",
      "Expenses",
      "Checkout",
      "Account security",
    ]);
  });

  it("maintenance sees Overview, Properties, Maintenance and Account security (no resident.view)", () => {
    expect(labels("maintenance")).toEqual([
      "Overview",
      "Properties",
      "Maintenance",
      "Inbox",
      "Account security",
    ]);
  });

  // AC16: every role is covered, and links point into the organisation (or the account).
  it("builds links for the organisation in the URL", () => {
    expect(ORG_ROLES.filter((r) => r !== "resident").map(labels)).toHaveLength(5);
    expect(managementNav("sunrise-pg", () => true).map((i) => i.href)).toEqual([
      "/o/sunrise-pg",
      "/o/sunrise-pg/properties",
      "/o/sunrise-pg/residents",
      "/o/sunrise-pg/staff",
      "/o/sunrise-pg/activity",
      "/o/sunrise-pg/maintenance",
      "/o/sunrise-pg/billing",
      "/o/sunrise-pg/payments",
      "/o/sunrise-pg/announcements",
      "/o/sunrise-pg/inbox",
      "/o/sunrise-pg/reports",
      "/o/sunrise-pg/expenses",
      "/o/sunrise-pg/checkout",
      "/account/security",
    ]);
  });

  it("marks Overview current only on its own page, other sections on their sub-pages", () => {
    const [overview, , , staff] = managementNav("sunrise-pg", () => true);
    expect(isCurrent(overview!, "/o/sunrise-pg")).toBe(true);
    expect(isCurrent(overview!, "/o/sunrise-pg/staff")).toBe(false);
    expect(isCurrent(staff!, "/o/sunrise-pg/staff")).toBe(true);
    expect(isCurrent(staff!, "/o/sunrise-pg/staff/invite")).toBe(true);
    expect(isCurrent(staff!, "/o/sunrise-pg/staffing")).toBe(false);
  });
});

describe("resident portal navigation (AC16)", () => {
  it("has Home, Complaints, Invoices, Payments, Inbox, Profile and Moving out", () => {
    expect(PORTAL_NAV.map((i) => [i.label, i.href])).toEqual([
      ["Home", "/portal"],
      ["Complaints", "/portal/complaints"],
      ["Invoices", "/portal/invoices"],
      ["Payments", "/portal/payments"],
      ["Inbox", "/portal/inbox"],
      ["Profile", "/portal/profile"],
      ["Moving out", "/portal/checkout"],
    ]);
  });
});

describe("a support context's navigation (human decision 2026-12-07)", () => {
  it("shows Reports but no Expenses link, so no dead link", () => {
    const items = managementNav("sunrise-pg", (permission) =>
      supportNavAllows(permission, SUPPORT_VIEW_PERMISSIONS),
    ).map((item) => item.label);
    expect(items).toContain("Reports");
    expect(items).not.toContain("Expenses");
  });
});
