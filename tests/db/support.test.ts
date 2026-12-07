import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { withTenant } from "@/server/db/tenant";
import { authorize } from "@/server/identity/authorize";
import type { PlatformCtx } from "@/server/identity/platform";
import {
  getCase,
  getPlatformCase,
  grantSupportAccess,
  listActiveGrants,
  listCases,
  listPlatformCases,
  openCase,
  platformReply,
  recordSupportAccess,
  replyToCase,
  revokeSupportAccess,
  setCaseStatus,
} from "@/server/support";
import { listProperties, createProperty } from "@/server/inventory/properties";
import { adminDatabaseUrl } from "../support/database";
import {
  codeOf,
  ctxOf,
  database,
  deps,
  newOrg,
  newStaff,
  pool,
  run,
  setSubscription,
  type Org,
} from "../support/inventory";

/**
 * Support cases and support access against the real database as app_rw
 * (subscriptions-and-support-05): AC6 (cases), AC7 (grants, the support context, audit).
 */
afterAll(() => pool.end());

const limits = { SUPPORT_ACCESS_MAX_HOURS: 72 };
const HOUR = 3_600_000;
const base = { name: "Support House", address: "1 Test Road", mode: "pg" as const };

async function platformUser(role: "platform_admin" | "support_operator", label: string) {
  const userId = `${label}-${run}-${randomUUID().slice(0, 6)}`;
  const email = `${userId}@platform.example`;
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
  try {
    await admin.query(
      `insert into "user" (id, name, email, email_verified, two_factor_enabled)
       values ($1, $1, $2, true, true)`,
      [userId, email],
    );
    await admin.query(`insert into platform_roles (user_id, role) values ($1, $2)`, [userId, role]);
  } finally {
    await admin.end();
  }
  const ctx: PlatformCtx = { userId, sessionId: "s", name: userId, email, roles: [role] };
  return { userId, email, ctx };
}

async function auditRows(org: Org, action: string) {
  return withTenant(
    { orgId: org.orgId },
    async (tx) =>
      (
        await tx.execute<{ actor_role: string; actor_user_id: string; after: unknown }>(
          sql`select actor_role, actor_user_id, after from audit_log where action = ${action} order by id`,
        )
      ).rows,
    database,
  );
}

describe("support cases (AC6)", () => {
  it("an owner opens a case, both sides exchange messages, bodies are never audited", async () => {
    // AC6
    const org = await newOrg("case");
    const operator = await platformUser("support_operator", "case-op");
    const { caseId } = await openCase(
      org.ownerCtx,
      { subject: "Need more beds", message: "secret-body-one" },
      deps,
    );
    await platformReply(operator.ctx, { orgId: org.orgId, caseId, body: "secret-body-two" }, deps);
    await replyToCase(org.ownerCtx, { caseId, body: "secret-body-three" }, deps);
    const detail = await getCase(org.ownerCtx, { caseId }, deps);
    expect(detail.messages.map((m) => [m.authorKind, m.body])).toEqual([
      ["customer", "secret-body-one"],
      ["platform", "secret-body-two"],
      ["customer", "secret-body-three"],
    ]);
    expect(detail.status).toBe("open");
    await setCaseStatus(operator.ctx, { orgId: org.orgId, caseId, status: "resolved" }, deps);
    expect((await getCase(org.ownerCtx, { caseId }, deps)).status).toBe("resolved");
    expect((await listCases(org.ownerCtx, deps)).map((c) => c.id)).toEqual([caseId]);

    for (const action of [
      "support.case_opened",
      "support.message_posted",
      "support.case_status_set",
    ]) {
      expect(JSON.stringify(await auditRows(org, action))).not.toContain("secret-body");
    }
    expect((await auditRows(org, "support.message_posted")).map((r) => r.actor_role)).toEqual([
      "support_operator",
      "owner",
    ]);
  });

  it("another organisation's case is NOT_FOUND; a warden can't open one; invalid input fails", async () => {
    // AC6
    const a = await newOrg("case-a");
    const b = await newOrg("case-b");
    const { caseId } = await openCase(a.ownerCtx, { subject: "A", message: "hello" }, deps);
    expect(await codeOf(getCase(b.ownerCtx, { caseId }, deps))).toBe("NOT_FOUND");
    expect(await codeOf(replyToCase(b.ownerCtx, { caseId, body: "x" }, deps))).toBe("NOT_FOUND");
    expect(await codeOf(getCase(a.ownerCtx, { caseId: "nope" }, deps))).toBe("NOT_FOUND");
    const warden = await newStaff(a, "warden");
    expect(await codeOf(openCase(warden.ctx, { subject: "No", message: "no" }, deps))).toBe(
      "FORBIDDEN",
    );
    const admin = await newStaff(a, "admin");
    expect(await codeOf(openCase(admin.ctx, { subject: "Yes", message: "yes" }, deps))).toBe("ok");
    await expect(
      openCase(a.ownerCtx, { subject: "Long", message: "x".repeat(5001) }, deps),
    ).rejects.toThrow();
    expect(await listCases(b.ownerCtx, deps)).toEqual([]);
  });

  it("platform roles see every organisation's cases; a non-platform user is FORBIDDEN", async () => {
    // AC6
    const a = await newOrg("case-p1");
    const b = await newOrg("case-p2");
    const operator = await platformUser("support_operator", "list-op");
    const one = await openCase(a.ownerCtx, { subject: "From A", message: "m" }, deps);
    const two = await openCase(b.ownerCtx, { subject: "From B", message: "m" }, deps);
    const all = (await listPlatformCases(operator.ctx, {}, deps)).map((c) => c.id);
    expect(all).toContain(one.caseId);
    expect(all).toContain(two.caseId);
    const none: PlatformCtx = { ...operator.ctx, roles: [] };
    expect(await codeOf(listPlatformCases(none, {}, deps))).toBe("FORBIDDEN");
    expect(await codeOf(getPlatformCase(none, { orgId: a.orgId, caseId: one.caseId }, deps))).toBe(
      "FORBIDDEN",
    );
    expect(
      await codeOf(getPlatformCase(operator.ctx, { orgId: b.orgId, caseId: one.caseId }, deps)),
    ).toBe("NOT_FOUND");
  });

  it("works on a read-only organisation (opening a case is a read permission)", async () => {
    // AC6
    const org = await newOrg("case-ro");
    await setSubscription(org, { status: "read_only" });
    const ctx = await ctxOf(org.ownerId, org.slug);
    expect(await codeOf(openCase(ctx, { subject: "Help", message: "we lapsed" }, deps))).toBe("ok");
  });
});

describe("support access grants and the support context (AC7)", () => {
  it("without a grant the operator gets not-found; with one, a read-only context", async () => {
    // AC7
    const org = await newOrg("grant");
    await createProperty(org.ownerCtx, { ...base, code: "SG-1" }, deps);
    const operator = await platformUser("support_operator", "grant-op");
    await expect(ctxOf(operator.userId, org.slug)).rejects.toThrow(/no ctx/);

    const { grantId, expiresAt } = await grantSupportAccess(
      org.ownerCtx,
      { email: operator.email, hours: 2, reason: "Investigate sync" },
      { database, limits },
    );
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(HOUR);
    const ctx = await ctxOf(operator.userId, org.slug);
    expect(ctx.support?.grantId).toBe(grantId);
    // Views work…
    expect((await listProperties(ctx, {}, deps)).properties.length).toBe(1);
    // …writes, identity documents, exports and cases don't.
    expect(await codeOf(createProperty(ctx, { ...base, code: "SG-2" }, deps))).toBe("FORBIDDEN");
    for (const permission of [
      "document.identity.view",
      "report.export",
      "property.manage",
      "staff.manage",
      "org.owner",
      "support.open",
    ] as const) {
      expect(() => authorize(ctx, permission), permission).toThrow(/read-only|Your role/);
    }
    expect(await codeOf(openCase(ctx, { subject: "x", message: "y" }, deps))).toBe("FORBIDDEN");
    expect((await auditRows(org, "support.access_granted")).length).toBe(1);
  });

  it("revoke and expiry bring back the 404; a plain user can't be granted; one grant per operator", async () => {
    // AC7
    const org = await newOrg("grant2");
    const operator = await platformUser("platform_admin", "grant2-op");
    const granted = await grantSupportAccess(
      org.ownerCtx,
      { email: operator.email, hours: 1, reason: "r" },
      { database, limits },
    );
    expect(
      await codeOf(
        grantSupportAccess(
          org.ownerCtx,
          { email: operator.email, hours: 1, reason: "again" },
          { database, limits },
        ),
      ),
    ).toBe("CONFLICT");
    expect((await listActiveGrants(org.ownerCtx, { database })).length).toBe(1);

    await revokeSupportAccess(org.ownerCtx, { grantId: granted.grantId }, { database });
    await expect(ctxOf(operator.userId, org.slug)).rejects.toThrow(/no ctx/);
    expect((await auditRows(org, "support.access_revoked")).length).toBe(1);
    // Revoking again changes nothing and writes nothing.
    await revokeSupportAccess(org.ownerCtx, { grantId: granted.grantId }, { database });
    expect((await auditRows(org, "support.access_revoked")).length).toBe(1);

    // A new grant works, then expires.
    const again = await grantSupportAccess(
      org.ownerCtx,
      { email: operator.email, hours: 1, reason: "second" },
      { database, limits },
    );
    expect((await ctxOf(operator.userId, org.slug)).support).toBeDefined();
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    await admin.query(
      `update support_access_grants set expires_at = now() - interval '1 minute' where id = $1`,
      [again.grantId],
    );
    await admin.end();
    await expect(ctxOf(operator.userId, org.slug)).rejects.toThrow(/no ctx/);
    // An expired grant doesn't block a new one.
    expect(
      await codeOf(
        grantSupportAccess(
          org.ownerCtx,
          { email: operator.email, hours: 1, reason: "third" },
          { database, limits },
        ),
      ),
    ).toBe("ok");

    const plain = await newStaff(org, "admin");
    const nobody = `${plain.userId}@inventory.example`;
    expect(
      await codeOf(
        grantSupportAccess(
          org.ownerCtx,
          { email: nobody, hours: 1, reason: "r" },
          { database, limits },
        ),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(
      await codeOf(
        grantSupportAccess(
          org.ownerCtx,
          { email: operator.email, hours: 73, reason: "r" },
          {
            database,
            limits,
          },
        ),
      ),
    ).toBe("VALIDATION_FAILED");
  });

  it("only the owner grants or revokes; another organisation's grant is NOT_FOUND", async () => {
    // AC7
    const a = await newOrg("grant3a");
    const b = await newOrg("grant3b");
    const operator = await platformUser("support_operator", "grant3-op");
    const adminA = await newStaff(a, "admin");
    expect(
      await codeOf(
        grantSupportAccess(
          adminA.ctx,
          { email: operator.email, hours: 1, reason: "r" },
          { database, limits },
        ),
      ),
    ).toBe("FORBIDDEN");
    const { grantId } = await grantSupportAccess(
      a.ownerCtx,
      { email: operator.email, hours: 1, reason: "r" },
      { database, limits },
    );
    expect(await codeOf(revokeSupportAccess(b.ownerCtx, { grantId }, { database }))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(revokeSupportAccess(adminA.ctx, { grantId }, { database }))).toBe(
      "FORBIDDEN",
    );
  });

  it("support.accessed is audited at most once per hour per grant", async () => {
    // AC7
    const org = await newOrg("grant4");
    const operator = await platformUser("support_operator", "grant4-op");
    await grantSupportAccess(
      org.ownerCtx,
      { email: operator.email, hours: 5, reason: "audit" },
      { database, limits },
    );
    const ctx = await ctxOf(operator.userId, org.slug);
    const clock = fakeClock(new Date());
    const dep = { database, clock };
    expect(await recordSupportAccess(ctx as never, dep)).toBe(true);
    expect(await recordSupportAccess(ctx as never, dep)).toBe(false);
    clock.advance(HOUR - 1000);
    expect(await recordSupportAccess(ctx as never, dep)).toBe(false);
    // Concurrent page views write one row.
    clock.advance(2000);
    const results = await Promise.all([
      recordSupportAccess(ctx as never, dep),
      recordSupportAccess(ctx as never, dep),
      recordSupportAccess(ctx as never, dep),
    ]);
    expect(results.filter(Boolean).length).toBe(1);
    const rows = await auditRows(org, "support.accessed");
    expect(rows.length).toBe(2);
    expect(
      rows.every((r) => r.actor_role === "support" && r.actor_user_id === operator.userId),
    ).toBe(true);
    // An ordinary member's context is never audited.
    expect(await recordSupportAccess(org.ownerCtx, dep)).toBe(false);
  });
});
