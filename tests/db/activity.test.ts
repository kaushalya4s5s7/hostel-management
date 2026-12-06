import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OrgRole } from "@/lib/roles";
import { listActivity } from "@/server/audit/activity";
import type { ActivityQuery } from "@/server/audit/activity-query";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { AppError } from "@/server/errors";
import type { AuthzCtx } from "@/server/identity/authorize";
import { adminDatabaseUrl, appDatabaseUrl } from "../support/database";

/**
 * The activity view over the audit log (identity-and-access-09, AC14), against the real
 * database as app_rw: newest first with a stable order, 20 per page, filters by actor and
 * action, actors named only through this organisation's memberships, and never a row of another
 * organisation, whatever the query asks for. Rows are seeded as the test database's
 * administrator, because app_rw may not choose `created_at` (migration 0005) and the order
 * tests need fixed times, ties included.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 1 });
const database = drizzle({ client: pool, schema });
const admin = new Client({ connectionString: adminDatabaseUrl() });

const run = randomUUID().slice(0, 8);
const orgA = randomUUID();
const orgB = randomUUID();
const ownerA = `owner-a-${run}`;
const adminA = `admin-a-${run}`;
const revokedA = `revoked-a-${run}`;
const ownerB = `owner-b-${run}`;

const BASE = Date.parse("2026-11-01T00:00:00Z");
const minutes = (n: number) => new Date(BASE + n * 60_000).toISOString();

function ctx(orgId: string, userId: string, role: OrgRole): AuthzCtx {
  return { orgId, userId, role, membershipId: randomUUID(), propertyScope: "all" };
}

function query(overrides: Partial<ActivityQuery> = {}): ActivityQuery {
  return { page: 1, pageSize: 20, offset: 0, actor: null, action: null, ...overrides };
}

async function addAudit(row: {
  orgId: string;
  actor: string | null;
  role?: string | null;
  action: string;
  entityId?: string;
  reason?: string | null;
  before?: unknown;
  after?: unknown;
  requestId?: string;
  at: string;
}): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    `insert into audit_log (org_id, actor_user_id, actor_role, action, entity_type, entity_id,
                            reason, before, after, request_id, created_at)
     values ($1, $2, $3, $4, 'organization', $5, $6, $7, $8, $9, $10) returning id::text`,
    [
      row.orgId,
      row.actor,
      row.role ?? (row.actor ? "owner" : null),
      row.action,
      row.entityId ?? row.orgId,
      row.reason ?? null,
      row.before === undefined ? null : JSON.stringify(row.before),
      row.after === undefined ? null : JSON.stringify(row.after),
      row.requestId ?? `req-${run}`,
      row.at,
    ],
  );
  return rows[0]!.id;
}

/** Ids of org A's seeded rows, newest first: what the service must return, in this order. */
const expectedA: string[] = [];

beforeAll(async () => {
  await admin.connect();
  for (const [id, name] of [
    [orgA, "Activity A"],
    [orgB, "Activity B"],
  ] as const) {
    await admin.query(`insert into organizations (id, name, slug) values ($1, $2, $3)`, [
      id,
      `${name} ${run}`,
      `activity-${id}`,
    ]);
  }
  for (const [id, name] of [
    [ownerA, "Asha Owner"],
    [adminA, "Ravi Admin"],
    [revokedA, "Old Warden"],
    [ownerB, "Bina Other"],
  ] as const) {
    await admin.query(
      `insert into "user" (id, name, email, email_verified) values ($1, $2, $3, true)`,
      [id, name, `${id}@activity.example`],
    );
  }
  await admin.query(
    `insert into memberships (org_id, user_id, role, all_properties) values
       ($1, $2, 'owner', true), ($1, $3, 'admin', true), ($4, $5, 'owner', true)`,
    [orgA, ownerA, adminA, orgB, ownerB],
  );
  await admin.query(
    `insert into memberships (org_id, user_id, role, status, revoked_at)
     values ($1, $2, 'warden', 'revoked', now())`,
    [orgA, revokedA],
  );

  // Org A: 25 rows at distinct minutes (oldest first), then 3 rows sharing one instant
  // (the tie the id breaks), newest of all.
  const seeded: string[] = [];
  for (let i = 0; i < 25; i++) {
    const actor = i % 5 === 0 ? adminA : i === 7 ? revokedA : ownerA;
    const action = i === 0 ? "organization.created" : i % 2 ? "invitation.created" : "mfa.enabled";
    seeded.push(await addAudit({ orgId: orgA, actor, action, at: minutes(i) }));
  }
  for (let i = 0; i < 3; i++) {
    seeded.push(
      await addAudit({ orgId: orgA, actor: ownerA, action: "membership.revoked", at: minutes(60) }),
    );
  }
  expectedA.push(...seeded.reverse());

  // Org B: rows newer than all of A's, by B's owner and even "by" A's owner (a forged row).
  for (let i = 0; i < 5; i++) {
    await addAudit({ orgId: orgB, actor: ownerB, action: "invitation.created", at: minutes(90) });
  }
  await addAudit({ orgId: orgB, actor: ownerA, action: "organization.created", at: minutes(91) });
});

afterAll(async () => {
  await admin.end();
  await pool.end();
});

describe("listActivity", () => {
  // AC14: newest first, ties broken by id (newest first), 20 per page.
  it("lists the organisation's entries newest first, 20 per page, in a stable order", async () => {
    const first = await listActivity(ctx(orgA, ownerA, "owner"), query(), database);
    expect(first.entries).toHaveLength(20);
    expect(first.entries.map((entry) => entry.id)).toEqual(expectedA.slice(0, 20));
    expect(first).toMatchObject({ page: 1, hasPrevious: false, hasNext: true });

    const second = await listActivity(
      ctx(orgA, ownerA, "owner"),
      query({ page: 2, offset: 20 }),
      database,
    );
    expect(second.entries.map((entry) => entry.id)).toEqual(expectedA.slice(20));
    expect(second).toMatchObject({ page: 2, hasPrevious: true, hasNext: false });

    const again = await listActivity(ctx(orgA, ownerA, "owner"), query(), database);
    expect(again.entries.map((entry) => entry.id)).toEqual(expectedA.slice(0, 20));
  });

  // AC14: a page past the end is empty, not an error.
  it("returns an empty page past the end", async () => {
    const page = await listActivity(
      ctx(orgA, adminA, "admin"),
      query({ page: 9, offset: 160 }),
      database,
    );
    expect(page.entries).toEqual([]);
    expect(page).toMatchObject({ hasPrevious: true, hasNext: false });
  });

  // AC14: filters by action and by actor, together or alone.
  it("filters by action and by actor", async () => {
    const owner = ctx(orgA, ownerA, "owner");
    const created = await listActivity(owner, query({ action: "organization.created" }), database);
    expect(created.entries.map((entry) => entry.action)).toEqual(["organization.created"]);
    expect(created.entries[0]?.actor).toEqual({
      name: "Ravi Admin",
      email: `${adminA}@activity.example`,
    });

    const byAdmin = await listActivity(owner, query({ actor: adminA }), database);
    expect(byAdmin.entries).toHaveLength(5);
    expect(byAdmin.entries.every((entry) => entry.actor?.name === "Ravi Admin")).toBe(true);

    const both = await listActivity(
      owner,
      query({ actor: adminA, action: "mfa.enabled" }),
      database,
    );
    expect(both.entries.map((entry) => entry.action)).toEqual(["mfa.enabled", "mfa.enabled"]);

    // A revoked member's past actions stay findable.
    const byRevoked = await listActivity(owner, query({ actor: revokedA }), database);
    expect(byRevoked.entries).toHaveLength(1);
  });

  // AC14: the actor filter offers exactly this organisation's members, revoked ones included.
  it("offers this organisation's members as actors, by name", async () => {
    const page = await listActivity(ctx(orgA, ownerA, "owner"), query(), database);
    expect(page.actors).toEqual([
      { userId: ownerA, name: "Asha Owner", email: `${ownerA}@activity.example` },
      { userId: revokedA, name: "Old Warden", email: `${revokedA}@activity.example` },
      { userId: adminA, name: "Ravi Admin", email: `${adminA}@activity.example` },
    ]);
  });

  // AC14: never another organisation's entries, even when the query names its member.
  it("never shows another organisation's entries, even with a forged actor id", async () => {
    const owner = ctx(orgA, ownerA, "owner");
    const all = await listActivity(owner, query({ pageSize: 100 }), database);
    expect(all.entries.map((entry) => entry.id)).toEqual(expectedA);

    // B's owner is not a member of A: the filter is refused, not answered.
    await expect(listActivity(owner, query({ actor: ownerB }), database)).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      fieldErrors: { actor: [expect.any(String)] },
    });

    // A's owner did act in B (forged row); A's view still has only A's rows.
    const mine = await listActivity(owner, query({ actor: ownerA, pageSize: 100 }), database);
    expect(mine.entries.every((entry) => expectedA.includes(entry.id))).toBe(true);

    // And B's owner sees only B's six rows.
    const other = await listActivity(ctx(orgB, ownerB, "owner"), query(), database);
    expect(other.entries).toHaveLength(6);
    expect(other.entries.some((entry) => expectedA.includes(entry.id))).toBe(false);
  });

  // AC14: an actor is named only through this organisation's memberships.
  it("does not name an actor who is not a member of this organisation", async () => {
    const page = await listActivity(ctx(orgB, ownerB, "owner"), query(), database);
    const forged = page.entries.find((entry) => entry.action === "organization.created");
    expect(forged).toMatchObject({ actor: null, system: false, actorRole: "owner" });
  });

  // AC14: what each entry carries; snapshots stay redacted.
  it("returns entity, reason, request id, time and redacted snapshots", async () => {
    const orgC = randomUUID();
    await admin.query(`insert into organizations (id, name, slug) values ($1, 'C', $2)`, [
      orgC,
      `activity-${orgC}`,
    ]);
    await admin.query(
      `insert into memberships (org_id, user_id, role, all_properties) values ($1, $2, 'owner', true)`,
      [orgC, ownerA],
    );
    const entityId = randomUUID();
    await addAudit({
      orgId: orgC,
      actor: ownerA,
      action: "membership.revoked",
      entityId,
      reason: "Left the job",
      before: { role: "warden", email: "[redacted]" },
      after: { status: "revoked", token: "leaked-in-the-past", nested: { password: "x" } },
      requestId: "req-snap-1",
      at: minutes(5),
    });
    await addAudit({ orgId: orgC, actor: null, action: "organization.created", at: minutes(1) });

    const page = await listActivity(ctx(orgC, ownerA, "owner"), query(), database);
    expect(page.entries[0]).toMatchObject({
      action: "membership.revoked",
      actionLabel: "Member revoked",
      entity: { type: "organization", id: entityId },
      reason: "Left the job",
      requestId: "req-snap-1",
      actorRole: "owner",
      system: false,
      before: { role: "warden", email: "[redacted]" },
      after: { status: "revoked", token: "[redacted]", nested: { password: "[redacted]" } },
    });
    expect(page.entries[0]?.at).toEqual(new Date(minutes(5)));
    expect(page.entries[1]).toMatchObject({ actor: null, system: true });
  });

  // AC14: warden, accountant and maintenance → FORBIDDEN (before any query).
  it.each(["warden", "accountant", "maintenance", "resident"] as const)(
    "%s → FORBIDDEN",
    async (role) => {
      const error = await listActivity(ctx(orgA, ownerA, role), query(), database).catch(
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe("FORBIDDEN");
    },
  );
});

describe("audit_log under RLS", () => {
  // AC14: the second layer: inside org A's tenant transaction, an unfiltered read of the audit
  // log returns A's rows only.
  it("an unfiltered read in a tenant transaction sees only that organisation", async () => {
    const orgs = await withTenant(
      { orgId: orgA },
      async (tx) =>
        (
          await tx.execute<{ org_id: string }>(
            sql`select distinct org_id from audit_log where org_id in (${orgA}, ${orgB})`,
          )
        ).rows,
      database,
    );
    expect(orgs).toEqual([{ org_id: orgA }]);
  });
});
