import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { appDatabaseUrl, migratorDatabaseUrl } from "../support/database";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-request-id": "req-audit-1" }),
}));

const { recordAudit } = await import("@/server/audit/record");

const pool = new Pool({ connectionString: appDatabaseUrl(), max: 2 });
const database = drizzle({ client: pool, schema });
const org = randomUUID();

type AuditRow = {
  org_id: string;
  actor_user_id: string | null;
  actor_role: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  property_id: string | null;
  reason: string | null;
  before: unknown;
  after: unknown;
  request_id: string | null;
  created_at: string;
};

async function rowsFor(entityId: string): Promise<AuditRow[]> {
  return withTenant(
    { orgId: org },
    async (tx) =>
      (await tx.execute<AuditRow>(sql`select * from audit_log where entity_id = ${entityId}`)).rows,
    database,
  );
}

beforeAll(async () => {
  await database.execute(
    sql`insert into organizations (id, name, slug) values (${org}, 'Audit Org', ${"audit-" + org})`,
  );
});
afterAll(() => pool.end());

describe("recordAudit", () => {
  // AC11
  it("writes every field, with before/after redacted, in the caller's transaction", async () => {
    const entityId = randomUUID();
    const propertyId = randomUUID();
    await withTenant(
      { orgId: org },
      (tx) =>
        recordAudit(tx, {
          orgId: org,
          actor: { userId: "user-1", role: "owner" },
          action: "resident.updated",
          entity: { type: "resident", id: entityId },
          propertyId,
          reason: "Corrected phone number",
          before: { name: "Asha", phone: "9800000000", nested: { email: "a@b.in" } },
          after: { name: "Asha", phone: "9811111111" },
        }),
      database,
    );
    const [row] = await rowsFor(entityId);
    expect(row).toMatchObject({
      org_id: org,
      actor_user_id: "user-1",
      actor_role: "owner",
      action: "resident.updated",
      entity_type: "resident",
      entity_id: entityId,
      property_id: propertyId,
      reason: "Corrected phone number",
      before: { name: "Asha", phone: "[redacted]", nested: { email: "[redacted]" } },
      after: { name: "Asha", phone: "[redacted]" },
      request_id: "req-audit-1",
    });
    const createdAt = new Date(row?.created_at ?? "");
    expect(Math.abs(Date.now() - createdAt.getTime())).toBeLessThan(60_000);
    // Only the snapshots: the row's random uuids can contain "98000" by chance (R51).
    expect(JSON.stringify({ before: row?.before, after: row?.after })).not.toMatch(
      /98000|98111|a@b\.in/,
    );
  });

  // AC11: a system action (job, webhook) has no user; an explicit request id wins.
  it("records a system actor and an explicit request id", async () => {
    const entityId = randomUUID();
    await withTenant(
      { orgId: org },
      (tx) =>
        recordAudit(tx, {
          orgId: org,
          actor: null,
          action: "invoice.issued",
          entity: { type: "invoice", id: entityId },
          requestId: "job-42",
        }),
      database,
    );
    const [row] = await rowsFor(entityId);
    expect(row).toMatchObject({
      actor_user_id: null,
      actor_role: null,
      before: null,
      after: null,
      reason: null,
      request_id: "job-42",
    });
  });

  // AC11
  it("leaves no row when the transaction rolls back", async () => {
    const entityId = randomUUID();
    await expect(
      withTenant(
        { orgId: org },
        async (tx) => {
          await recordAudit(tx, {
            orgId: org,
            actor: { userId: "user-1", role: "owner" },
            action: "bed.created",
            entity: { type: "bed", id: entityId },
          });
          throw new Error("the change itself failed");
        },
        database,
      ),
    ).rejects.toThrow("the change itself failed");
    expect(await rowsFor(entityId)).toEqual([]);
  });

  // AC11 + AC10: an audit row can't be written into another organisation.
  it("rejects an entry for another organisation (RLS)", async () => {
    const other = randomUUID();
    await expect(
      withTenant(
        { orgId: org },
        (tx) =>
          recordAudit(tx, {
            orgId: other,
            actor: null,
            action: "x.y",
            entity: { type: "x", id: "1" },
          }),
        database,
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });

  // AC11
  it("rejects a malformed action or empty entity before writing", async () => {
    for (const entry of [
      { action: "Bad Action", entity: { type: "bed", id: "1" } },
      { action: "bed.created", entity: { type: "", id: "1" } },
      { action: "bed.created", entity: { type: "bed", id: "" } },
    ]) {
      await expect(
        withTenant(
          { orgId: org },
          (tx) => recordAudit(tx, { orgId: org, actor: null, ...entry }),
          database,
        ),
      ).rejects.toThrow(/audit entry/);
    }
  });
});

describe("audit_log is append-only", () => {
  // AC11
  it("UPDATE and DELETE as app_rw fail", async () => {
    for (const statement of [
      sql`update audit_log set reason = 'tampered'`,
      sql`delete from audit_log`,
      sql`truncate audit_log`,
    ]) {
      await expect(
        withTenant({ orgId: org }, (tx) => tx.execute(statement), database),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
    }
  });

  // AC11: even the owner role can't rewrite history (trigger, doc 04 §4.2.9).
  it("UPDATE and DELETE fail for the table owner too", async () => {
    const owner = new Client({ connectionString: migratorDatabaseUrl() });
    await owner.connect();
    try {
      await owner.query("begin");
      await owner.query("select set_config('app.org_id', $1, true)", [org]);
      await expect(owner.query("update audit_log set reason = 'x'")).rejects.toThrow(/append-only/);
      await owner.query("rollback");
      await owner.query("begin");
      await owner.query("select set_config('app.org_id', $1, true)", [org]);
      await expect(owner.query("delete from audit_log")).rejects.toThrow(/append-only/);
      await owner.query("rollback");
      await expect(owner.query("truncate audit_log")).rejects.toThrow(/append-only/);
    } finally {
      await owner.end();
    }
  });

  // AC11: the privileges themselves, independent of the trigger.
  it("app_rw holds no UPDATE, DELETE or TRUNCATE privilege on audit_log", async () => {
    const result = await database.execute<{ u: boolean; d: boolean; t: boolean }>(
      sql`select has_table_privilege('app_rw', 'audit_log', 'UPDATE') as u,
                 has_table_privilege('app_rw', 'audit_log', 'DELETE') as d,
                 has_table_privilege('app_rw', 'audit_log', 'TRUNCATE') as t`,
    );
    expect(result.rows[0]).toEqual({ u: false, d: false, t: false });
  });

  // AC11 (review of foundation-07): the database assigns id and created_at. An explicit id
  // would allow backdating, probing other tenants' ids through unique-key errors, and making
  // another organisation's next insert collide.
  it.each([
    [
      "id",
      sql`insert into audit_log (id, org_id, action, entity_type, entity_id)
               values (999999999, ${org}, 'x.forged', 'x', '1')`,
    ],
    [
      "created_at",
      sql`insert into audit_log (created_at, org_id, action, entity_type, entity_id)
               values ('2001-01-01', ${org}, 'x.forged', 'x', '1')`,
    ],
  ])("app_rw cannot choose %s", async (_column, statement) => {
    await expect(
      withTenant({ orgId: org }, (tx) => tx.execute(statement), database),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });
});
