import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ORG_ROLES, PLATFORM_ROLES, type OrgRole } from "@/lib/roles";
import { AppError } from "../errors";
import { authorize, type AuthzCtx, type Resource } from "./authorize";
import {
  assignableRoles,
  ownershipOf,
  PERMISSION_MATRIX,
  PERMISSIONS,
  platformAllows,
  PLATFORM_PERMISSIONS,
  type Grant,
  type Permission,
} from "./permissions";

/**
 * AC9: authorize() against doc 03 §3.5, generated from the document itself, so the matrix in
 * code and the matrix in the design can't drift apart: one case per role × permission cell.
 */
type DocCell = { permission: string; role: OrgRole; grant: Grant };

function matrixFromDoc(): DocCell[] {
  const doc = readFileSync("docs/design/03-api-contract.md", "utf8");
  const section = doc.slice(doc.indexOf("## 3.5"), doc.indexOf("## 3.6"));
  // Every table row in the section, so a row the parser can't read fails loudly instead of
  // silently dropping its permissions from the comparison.
  const [header, separator, ...lines] = section
    .split("\n")
    .filter((line) => line.trimStart().startsWith("|"));
  if (!header?.startsWith("| Permission |"))
    throw new Error("doc 03 §3.5: matrix header not found");
  if (!/^\|(\s*:?-+:?\s*\|)+\s*$/.test(separator ?? ""))
    throw new Error(`doc 03 §3.5: expected the separator row, got "${separator}"`);
  const roles = header
    .split("|")
    .slice(2, -1)
    .map((cell) => cell.trim());
  expect(roles).toEqual([...ORG_ROLES]);
  if (lines.length === 0) throw new Error("doc 03 §3.5: the matrix has no rows");
  const cells: DocCell[] = [];
  for (const line of lines) {
    if (!line.startsWith("| `") || !line.trimEnd().endsWith("|"))
      throw new Error(`doc 03 §3.5: unparseable row "${line}"`);
    const [first, ...rest] = line.trimEnd().split("|").slice(1, -1);
    if (rest.length !== roles.length)
      throw new Error(
        `doc 03 §3.5: expected ${roles.length} role cells, got ${rest.length} in "${line}"`,
      );
    const permissions = [...(first ?? "").matchAll(/`([^`]*)`/g)].map((match) => match[1]!);
    if (permissions.length === 0 || permissions.some((name) => !/^[a-z]+(\.[a-z]+)+$/.test(name)))
      throw new Error(`doc 03 §3.5: unparseable permission cell "${first}"`);
    rest.forEach((cell, index) => {
      const symbol = cell.trim().charAt(0);
      if (!["●", "◐", "—"].includes(symbol)) throw new Error(`unknown cell "${cell}" in "${line}"`);
      const grant: Grant = symbol === "●" ? "all" : symbol === "◐" ? "own" : "none";
      for (const permission of permissions)
        cells.push({ permission, role: roles[index] as OrgRole, grant });
    });
  }
  return cells;
}

const DOC_CELLS = matrixFromDoc();

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const PROPERTY = "33333333-3333-4333-8333-333333333333";
const OTHER_PROPERTY = "44444444-4444-4444-8444-444444444444";
const USER = "user-self";
const MEMBERSHIP = "55555555-5555-4555-8555-555555555555";

function ctxFor(role: OrgRole, propertyScope: AuthzCtx["propertyScope"] = "all"): AuthzCtx {
  return { userId: USER, orgId: ORG, role, membershipId: MEMBERSHIP, propertyScope };
}

/** A record of this organisation and property that belongs to, and is assigned to, nobody here. */
const someoneElses: Resource = {
  orgId: ORG,
  propertyId: PROPERTY,
  residentUserId: "user-other",
  assigneeMembershipId: "66666666-6666-4666-8666-666666666666",
};
/** The same record, owned by / assigned to the acting user. */
const mine: Resource = { ...someoneElses, residentUserId: USER, assigneeMembershipId: MEMBERSHIP };

function failure(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return "allowed";
}

describe("the permission matrix matches doc 03 §3.5", () => {
  // AC9: same permissions, nothing extra in code, nothing missing.
  it("lists exactly the doc's permissions", () => {
    expect([...new Set(DOC_CELLS.map((cell) => cell.permission))].sort()).toEqual(
      [...PERMISSIONS].sort(),
    );
    expect(DOC_CELLS).toHaveLength(PERMISSIONS.length * ORG_ROLES.length);
  });

  // AC9: one case per role × permission cell.
  it.each(DOC_CELLS.map((cell) => [cell.role, cell.permission, cell.grant] as const))(
    "%s × %s → %s",
    (role, permission, grant) => {
      const p = permission as Permission;
      expect(PERMISSION_MATRIX[p][role]).toBe(grant);
      const ctx = ctxFor(role);
      // A foreign organisation's record is never found, whatever the grant.
      expect(failure(() => authorize(ctx, p, { ...mine, orgId: OTHER_ORG }))).toBe("NOT_FOUND");
      if (grant === "all") {
        expect(authorize(ctx, p)).toBe("all");
        expect(authorize(ctx, p, someoneElses)).toBe("all");
      } else if (grant === "own") {
        expect(authorize(ctx, p)).toBe("own");
        expect(authorize(ctx, p, mine)).toBe("own");
        // Outside own records → 404, never 403 (doc 03 §3.6).
        expect(failure(() => authorize(ctx, p, someoneElses))).toBe("NOT_FOUND");
      } else {
        expect(failure(() => authorize(ctx, p))).toBe("FORBIDDEN");
        // A record the role can see (in scope; for a resident, their own) without the
        // permission → 403.
        expect(failure(() => authorize(ctx, p, mine))).toBe("FORBIDDEN");
      }
    },
  );
});

describe("property scope (AC9)", () => {
  const warden = (scope: AuthzCtx["propertyScope"]) => ctxFor("warden", scope);

  it("all_properties allows any property of the organisation", () => {
    expect(authorize(warden("all"), "allocation.manage", someoneElses)).toBe("all");
    expect(
      authorize(warden("all"), "allocation.manage", {
        ...someoneElses,
        propertyId: OTHER_PROPERTY,
      }),
    ).toBe("all");
  });

  it("an explicit list allows only those properties; others are not found", () => {
    const ctx = warden([PROPERTY]);
    expect(authorize(ctx, "allocation.manage", someoneElses)).toBe("all");
    expect(
      failure(() =>
        authorize(ctx, "allocation.manage", { ...someoneElses, propertyId: OTHER_PROPERTY }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("an empty list denies every property-scoped record", () => {
    expect(failure(() => authorize(warden([]), "allocation.manage", someoneElses))).toBe(
      "NOT_FOUND",
    );
  });

  it("out of scope wins over a missing permission: not found, not forbidden", () => {
    const ctx = ctxFor("maintenance", [PROPERTY]);
    expect(
      failure(() => authorize(ctx, "ledger.view", { ...someoneElses, propertyId: OTHER_PROPERTY })),
    ).toBe("NOT_FOUND");
    expect(failure(() => authorize(ctx, "ledger.view", someoneElses))).toBe("FORBIDDEN");
  });

  it("a record without a property (organisation-wide) is in every member's scope", () => {
    const orgWide: Resource = { ...someoneElses, propertyId: null };
    expect(authorize(ctxFor("admin", []), "audit.view", orgWide)).toBe("all");
  });
});

describe("ownership for ◐ permissions (AC9)", () => {
  it("maintenance: an assigned ticket or task only", () => {
    const ctx = ctxFor("maintenance");
    expect(authorize(ctx, "ticket.manage", mine)).toBe("own");
    expect(authorize(ctx, "task.manage", mine)).toBe("own");
    expect(failure(() => authorize(ctx, "ticket.manage", someoneElses))).toBe("NOT_FOUND");
    expect(
      failure(() => authorize(ctx, "task.manage", { ...someoneElses, assigneeMembershipId: null })),
    ).toBe("NOT_FOUND");
  });

  it("maintenance's ownership still needs the property in scope", () => {
    const ctx = ctxFor("maintenance", [OTHER_PROPERTY]);
    expect(failure(() => authorize(ctx, "ticket.manage", mine))).toBe("NOT_FOUND");
  });

  it("resident: own records only; someone else's are not found, even without the permission", () => {
    const ctx = ctxFor("resident", []);
    expect(authorize(ctx, "ledger.view", mine)).toBe("own");
    expect(failure(() => authorize(ctx, "ledger.view", someoneElses))).toBe("NOT_FOUND");
    expect(failure(() => authorize(ctx, "audit.view", someoneElses))).toBe("NOT_FOUND");
    expect(failure(() => authorize(ctx, "audit.view", mine))).toBe("FORBIDDEN");
    expect(
      failure(() => authorize(ctx, "ledger.view", { ...someoneElses, residentUserId: null })),
    ).toBe("NOT_FOUND");
  });

  it("names which ownership rule applies to each role", () => {
    expect(ownershipOf("resident")).toBe("self");
    expect(ownershipOf("maintenance")).toBe("assigned");
    for (const role of ["owner", "admin", "warden", "accountant"] as const) {
      expect(ownershipOf(role)).toBeNull();
    }
  });

  it("every ◐ cell belongs to a role with an ownership rule", () => {
    for (const cell of DOC_CELLS.filter((c) => c.grant === "own")) {
      expect(ownershipOf(cell.role), `${cell.role} × ${cell.permission}`).not.toBeNull();
    }
  });
});

describe("staff.manage ● (≤ admin): roles a member may grant", () => {
  it("owner grants every staff role; admin up to admin; others none; never resident", () => {
    expect(assignableRoles("owner")).toEqual([
      "owner",
      "admin",
      "warden",
      "accountant",
      "maintenance",
    ]);
    expect(assignableRoles("admin")).toEqual(["admin", "warden", "accountant", "maintenance"]);
    for (const role of ["warden", "accountant", "maintenance", "resident"] as const) {
      expect(assignableRoles(role)).toEqual([]);
    }
  });
});

describe("platform roles are separate from organisation roles (doc 03 §3.5)", () => {
  it("platform_admin → platform.manage + support.case; support_operator → support.case", () => {
    expect(PLATFORM_PERMISSIONS).toEqual(["platform.manage", "support.case"]);
    expect(platformAllows(["platform_admin"], "platform.manage")).toBe(true);
    expect(platformAllows(["platform_admin"], "support.case")).toBe(true);
    expect(platformAllows(["support_operator"], "support.case")).toBe(true);
    expect(platformAllows(["support_operator"], "platform.manage")).toBe(false);
    expect(platformAllows([], "support.case")).toBe(false);
    expect(PLATFORM_ROLES).toEqual(["platform_admin", "support_operator"]);
  });

  it("no organisation permission is granted by a platform role", () => {
    for (const permission of PERMISSIONS) {
      expect(PLATFORM_PERMISSIONS as readonly string[]).not.toContain(permission);
    }
  });
});

// resident-portal-01 (ADR-029)
describe("portal access phases in authorize()", () => {
  const resident = (
    portalAccess: "current" | "former" | "ended",
    subscriptionStatus?: "read_only" | "closed" | "active",
  ): AuthzCtx => ({
    userId: "u1",
    orgId: "o1",
    role: "resident",
    membershipId: "m1",
    propertyScope: [],
    portalAccess,
    ...(subscriptionStatus ? { subscriptionStatus } : {}),
  });
  const own: Resource = { orgId: "o1", residentUserId: "u1" };
  const code = (call: () => unknown) => {
    try {
      call();
    } catch (error) {
      return error instanceof AppError ? error.code : "other";
    }
    return "none";
  };

  // AC3
  it("a former resident reads, pays and disputes, and every other write is FORBIDDEN", () => {
    const ctx = resident("former", "active");
    expect(authorize(ctx, "ledger.view", own)).toBe("own");
    expect(authorize(ctx, "resident.view", own)).toBe("own");
    expect(authorize(ctx, "payment.record", own)).toBe("own");
    expect(authorize(ctx, "checkout.manage", own)).toBe("own");
    for (const permission of ["ticket.manage", "resident.manage"] as const) {
      expect(code(() => authorize(ctx, permission, own))).toBe("FORBIDDEN");
    }
    expect(() => authorize(ctx, "ticket.manage")).toThrowError(
      "Your stay has ended, so this is read-only.",
    );
  });

  // AC4
  it("an ended resident gets NOT_FOUND for every permission, read or write", () => {
    const ctx = resident("ended", "active");
    for (const permission of ["ledger.view", "ticket.manage", "payment.record"] as const) {
      expect(code(() => authorize(ctx, permission, own))).toBe("NOT_FOUND");
      expect(code(() => authorize(ctx, permission))).toBe("NOT_FOUND");
    }
  });

  // AC5
  it("a read-only or closed organisation answers ORG_READ_ONLY before the former message", () => {
    for (const status of ["read_only", "closed"] as const) {
      const ctx = resident("former", status);
      expect(code(() => authorize(ctx, "ticket.manage", own))).toBe("ORG_READ_ONLY");
      expect(code(() => authorize(ctx, "payment.record", own))).toBe("ORG_READ_ONLY");
      expect(authorize(ctx, "ledger.view", own)).toBe("own");
    }
  });

  it("a current resident and staff are unaffected", () => {
    expect(authorize(resident("current", "active"), "ticket.manage", own)).toBe("own");
    expect(
      authorize(
        { userId: "s", orgId: "o1", role: "owner", membershipId: "m", propertyScope: "all" },
        "ticket.manage",
      ),
    ).toBe("all");
  });
});
