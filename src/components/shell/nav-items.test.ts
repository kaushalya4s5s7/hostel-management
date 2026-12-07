import { describe, expect, it } from "vitest";
import { ORG_ROLES, type OrgRole } from "@/lib/roles";
import { roleAllows } from "@/server/identity";
import { isCurrent, managementNav, PORTAL_NAV } from "./nav-items";

const labels = (role: OrgRole) =>
  managementNav("sunrise-pg", (permission) => roleAllows(role, permission)).map((i) => i.label);

describe("management navigation (AC16)", () => {
  // AC16: owner/admin see Overview, Properties, Staff, Activity, Account security.
  it.each(["owner", "admin"] as const)("%s sees every built section", (role) => {
    expect(labels(role)).toEqual([
      "Overview",
      "Properties",
      "Residents",
      "Staff",
      "Activity",
      "Maintenance",
      "Billing",
      "Announcements",
      "Inbox",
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
      "Inbox",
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
      "/o/sunrise-pg/announcements",
      "/o/sunrise-pg/inbox",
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
  // AC14
  it("has Home, Payments, Complaints, Inbox and Profile", () => {
    expect(PORTAL_NAV.map((i) => [i.label, i.href])).toEqual([
      ["Home", "/portal"],
      ["Payments", "/portal/payments"],
      ["Complaints", "/portal/complaints"],
      ["Inbox", "/portal/inbox"],
      ["Profile", "/portal/profile"],
    ]);
  });

  // AC14
  it("marks Payments current on payments, invoices and receipts, and only there", () => {
    const payments = PORTAL_NAV.find((i) => i.label === "Payments")!;
    for (const path of [
      "/portal/payments",
      "/portal/payments/return",
      "/portal/invoices",
      "/portal/invoices/abc",
      "/portal/receipts",
      "/portal/receipts/2",
    ]) {
      expect(isCurrent(payments, path), path).toBe(true);
    }
    for (const path of ["/portal", "/portal/complaints", "/portal/invoicesx"]) {
      expect(isCurrent(payments, path), path).toBe(false);
    }
    const home = PORTAL_NAV[0]!;
    expect(isCurrent(home, "/portal/payments")).toBe(false);
  });
});
