import { describe, expect, it } from "vitest";
import { ORG_ROLES } from "@/lib/roles";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "./authorize";
import { grantOf, isWrite, PERMISSION_KIND, PERMISSIONS } from "./permissions";

/** AC5: every permission is classified as read or write; writes are refused on a lapsed plan. */
describe("permission classification (AC5)", () => {
  it("classifies every permission as read or write, and nothing else", () => {
    // AC5
    expect(Object.keys(PERMISSION_KIND).sort()).toEqual([...PERMISSIONS].sort());
    for (const permission of PERMISSIONS) {
      expect(["read", "write"]).toContain(PERMISSION_KIND[permission]);
    }
  });

  it("keeps viewing, exports and support cases as reads", () => {
    // AC5
    const reads = PERMISSIONS.filter((permission) => !isWrite(permission)).sort();
    expect(reads).toEqual(
      [
        "property.view",
        "resident.view",
        "document.identity.view",
        "ledger.view",
        "report.finance",
        "report.operations",
        "report.export",
        "audit.view",
        "support.open",
        // feature 8 (maintenance): tickets and tasks stay visible on a lapsed plan
        "ticket.view",
        "task.view",
        // communications: announcements and their delivery log stay visible
        "announcement.view",
        // subscriptions part 2: the organisation export works while read-only or closed
        "org.export",
        // closing and reopening change the lifecycle, never records: allowed while closed
        "org.close",
        // checkout-and-settlement: notices and settlements stay visible
        "checkout.view",
      ].sort(),
    );
  });
});

function ctxIn(role: (typeof ORG_ROLES)[number], status: AuthzCtx["subscriptionStatus"]): AuthzCtx {
  return {
    userId: "u1",
    orgId: "o1",
    role,
    membershipId: "m1",
    propertyScope: "all",
    subscriptionStatus: status,
  };
}

describe("authorize() on a lapsed subscription (AC5)", () => {
  it.each(["read_only", "closed"] as const)(
    "%s: every write permission → ORG_READ_ONLY, every read permission as before",
    (status) => {
      // AC5
      for (const role of ORG_ROLES) {
        for (const permission of PERMISSIONS) {
          const call = () => authorize(ctxIn(role, status), permission);
          if (isWrite(permission)) {
            expect(call, `${role} ${permission}`).toThrow(AppError);
            try {
              call();
            } catch (error) {
              expect((error as AppError).code).toBe("ORG_READ_ONLY");
            }
          } else if (grantOf(role, permission) === "none") {
            expect(call, `${role} ${permission}`).toThrow(/Your role/);
          } else {
            expect(call, `${role} ${permission}`).not.toThrow();
          }
        }
      }
    },
  );

  it.each(["trialing", "active", "grace", undefined] as const)(
    "%s: writes are as the matrix says",
    (status) => {
      // AC5
      expect(authorize(ctxIn("owner", status), "property.manage")).toBe("all");
      expect(() => authorize(ctxIn("warden", status), "property.manage")).toThrow(/Your role/);
    },
  );
});
