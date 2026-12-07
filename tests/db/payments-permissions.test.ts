import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { managementNav } from "@/components/shell/nav-items";
import type { OrgRole } from "@/lib/roles";
import { roleAllows } from "@/server/identity";
import { reviewPaymentProof, submitPaymentClaim } from "@/server/payments/claims";
import { startOnlinePayment } from "@/server/payments/online";
import { recordOfflinePayment } from "@/server/payments/record";
import { reversePayment } from "@/server/payments/reverse";
import { matchProviderSettlement, syncProviderSettlements } from "@/server/payments/settlements";
import { newPortalResident } from "../support/allocation";
import { LIMITS, codeOf } from "../support/billing";
import { newStaff, pool } from "../support/inventory";
import { adhoc, pay, payDeps, payResident, paySite, paymentCounts } from "../support/payments";
import { fakeProvider } from "../support/payments-provider";

/**
 * The payments permission matrix (payments-and-ledger-06, AC23; doc 03 §3.5): every role against
 * every action, the Payments pages' guards and nav section, and nothing written on a refusal.
 */
afterAll(() => pool.end());

type Action = "record" | "review" | "reverse" | "sync" | "match" | "start" | "claim";

/** Who may do what, role by role (the resident only starts and claims, for themself). */
const ALLOWED: Record<Action, readonly string[]> = {
  record: ["owner", "admin", "accountant"],
  review: ["owner", "admin", "accountant"],
  reverse: ["owner", "accountant"],
  sync: ["owner", "accountant"],
  match: ["owner", "accountant"],
  start: ["resident"],
  claim: ["resident"],
};

describe("every role against every payment action (AC23)", () => {
  // AC23
  it("allows exactly the matrix and refuses the rest with FORBIDDEN, writing nothing", async () => {
    const s = await paySite("perm", 3);
    const r = await payResident(s, 0);
    await adhoc(s, r.residentId, 1000, "2027-01-01");
    const paid = await pay(s, r.residentId, 100);
    const portal = await newPortalResident(s.org, "Perm");
    const none = randomUUID();
    const roles: Record<string, typeof s.accountant> = {
      owner: s.org.ownerCtx,
      admin: (await newStaff(s.org, "admin")).ctx,
      accountant: s.accountant,
      warden: (await newStaff(s.org, "warden")).ctx,
      maintenance: (await newStaff(s.org, "maintenance")).ctx,
      resident: portal.ctx,
    };
    const deps = {
      ...payDeps(),
      limits: { ...LIMITS, ONLINE_PAYMENT_EXPIRY_MINUTES: 30, PAYMENT_CLAIMS_MAX_PENDING: 3 },
      // The provider is down: a permitted fetch then ends in PROVIDER_UNAVAILABLE and writes nothing.
      provider: Object.assign(fakeProvider(), { failSettlements: true }),
    };
    const call = (action: Action, ctx: typeof s.accountant) => {
      switch (action) {
        case "record":
          return recordOfflinePayment(
            ctx,
            {
              residentId: none,
              amountPaise: 100,
              method: "cash",
              receivedOn: "2026-12-10",
              idempotencyKey: randomUUID(),
            },
            deps,
          );
        case "review":
          return reviewPaymentProof(ctx, { paymentId: none, decision: "accept" }, deps);
        case "reverse":
          return reversePayment(ctx, { paymentId: none, reason: "x" }, deps);
        case "sync":
          return syncProviderSettlements(ctx, { from: "2026-12-08", to: "2026-12-09" }, deps);
        case "match":
          return matchProviderSettlement(
            ctx,
            { settlementId: none, paymentId: paid.paymentId },
            deps,
          );
        case "start":
          return startOnlinePayment(ctx, { idempotencyKey: randomUUID() }, deps);
        case "claim":
          return submitPaymentClaim(
            ctx,
            {
              amountPaise: 100,
              method: "cash",
              paidOn: "2026-12-10",
              proofDocumentId: none,
              idempotencyKey: randomUUID(),
            },
            deps,
          );
      }
    };
    const before = await paymentCounts(s.org);
    for (const action of Object.keys(ALLOWED) as Action[]) {
      for (const [role, ctx] of Object.entries(roles)) {
        const code = await codeOf(call(action, ctx));
        if (ALLOWED[action].includes(role)) {
          // Allowed roles get past the permission check: the dummy ids then say NOT_FOUND (or a
          // nothing-due answer), never FORBIDDEN.
          expect(code, `${role} ${action}`).not.toBe("FORBIDDEN");
        } else {
          expect(code, `${role} ${action}`).toBe("FORBIDDEN");
        }
      }
    }
    expect(await paymentCounts(s.org)).toEqual(before);
  });

  // AC23
  it("a scope miss is NOT_FOUND, never FORBIDDEN, and writes nothing", async () => {
    const s = await paySite("perm-scope", 3);
    const r = await payResident(s, 0);
    await adhoc(s, r.residentId, 1000, "2027-01-01");
    const paid = await pay(s, r.residentId, 100);
    const outside = await newStaff(s.org, "accountant", []);
    const before = await paymentCounts(s.org);
    expect(
      await codeOf(
        recordOfflinePayment(
          outside.ctx,
          {
            residentId: r.residentId,
            propertyId: s.propertyId,
            amountPaise: 100,
            method: "cash",
            receivedOn: "2026-12-10",
            idempotencyKey: randomUUID(),
          },
          payDeps(),
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        reversePayment(outside.ctx, { paymentId: paid.paymentId, reason: "x" }, payDeps()),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        matchProviderSettlement(
          outside.ctx,
          { settlementId: randomUUID(), paymentId: paid.paymentId },
          payDeps(),
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(await paymentCounts(s.org)).toEqual(before);
  });
});

function pagesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return pagesUnder(path);
    return name === "page.tsx" ? [path] : [];
  });
}

describe("the Payments pages and nav (AC23)", () => {
  // AC23
  it("every Payments page and the statement guard with forbidden() and a payment permission", () => {
    const pages = [
      ...pagesUnder("src/app/o/[orgSlug]/payments"),
      "src/app/o/[orgSlug]/residents/[residentId]/statement/page.tsx",
    ];
    expect(pages.length).toBeGreaterThanOrEqual(5);
    for (const page of pages) {
      const source = readFileSync(page, "utf8");
      expect(source, page).toContain("forbidden()");
      expect(source, page).toMatch(/roleAllows\(ctx\.role, "(ledger\.view|payment\.record)"\)/);
    }
  });

  // AC23
  it("shows the Payments section to owner, admin and accountant only", () => {
    const sees = (role: OrgRole) =>
      managementNav("o", (permission) => roleAllows(role, permission)).some(
        (item) => item.label === "Payments",
      );
    expect(["owner", "admin", "accountant"].every((r) => sees(r as OrgRole))).toBe(true);
    expect(["warden", "maintenance"].some((r) => sees(r as OrgRole))).toBe(false);
  });
});
