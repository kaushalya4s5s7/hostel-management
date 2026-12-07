import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant, type Transaction } from "@/server/db/tenant";
import { appDatabaseUrl } from "../support/database";

/**
 * Layer 2 of tenant isolation (ADR-005), exercised as `app_rw` with raw SQL so layer 1 (scoped
 * queries) is bypassed. A single-connection pool makes "the same pooled connection" literal.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 1 });
const database = drizzle({ client: pool, schema });

const orgA = randomUUID();
const orgB = randomUUID();

type Row = { org_id: string; action: string };

type Executor = Pick<Transaction, "execute">;

/** Runs on `on`: the transaction inside withTenant, or the bare pool outside any tenant. */
async function auditRows(on: Executor, where = sql`true`): Promise<Row[]> {
  const result = await on.execute<Row>(
    sql`select org_id, action from audit_log where ${where} order by id`,
  );
  return result.rows;
}

async function insertAudit(on: Executor, orgId: string, action: string) {
  await on.execute(
    sql`insert into audit_log (org_id, action, entity_type, entity_id)
        values (${orgId}, ${action}, 'test', ${action})`,
  );
}

beforeAll(async () => {
  for (const id of [orgA, orgB]) {
    await database.execute(
      sql`insert into organizations (id, name, slug) values (${id}, ${"Org " + id}, ${"org-" + id})`,
    );
  }
  await withTenant({ orgId: orgA }, (tx) => insertAudit(tx, orgA, "a.created"), database);
  await withTenant({ orgId: orgB }, (tx) => insertAudit(tx, orgB, "b.created"), database);
});

afterAll(() => pool.end());

describe("withTenant + RLS", () => {
  // AC10
  it("inside withTenant(orgA) only org A's rows are visible", async () => {
    const rows = await withTenant({ orgId: orgA }, (tx) => auditRows(tx), database);
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.org_id))).toEqual(new Set([orgA]));
  });

  // AC10: even a query that names org B explicitly sees nothing.
  it("a query for org B's rows inside org A returns nothing", async () => {
    const rows = await withTenant(
      { orgId: orgA },
      (tx) => auditRows(tx, sql`org_id = ${orgB}`),
      database,
    );
    expect(rows).toEqual([]);
  });

  // AC10
  it("inserting a row for org B inside withTenant(orgA) is rejected", async () => {
    await expect(
      withTenant({ orgId: orgA }, (tx) => insertAudit(tx, orgB, "forged"), database),
    ).rejects.toMatchObject({
      // 42501 insufficient_privilege: "new row violates row-level security policy"
      cause: { code: "42501", message: expect.stringMatching(/row-level security/) },
    });
  });

  // AC10
  it("outside any tenant transaction a query returns zero rows (fails closed)", async () => {
    expect(await auditRows(database)).toEqual([]);
  });

  // AC10: the setting is transaction-local, so it never leaks to the next user of the connection.
  it("after a commit, the same pooled connection has no tenant set", async () => {
    await withTenant({ orgId: orgA }, (tx) => auditRows(tx), database);
    const setting = await database.execute<{ v: string | null }>(
      sql`select current_setting('app.org_id', true) as v`,
    );
    expect(setting.rows[0]?.v ?? "").toBe("");
    expect(await auditRows(database)).toEqual([]);
  });

  // AC10
  it("after a rollback, the same pooled connection has no tenant set", async () => {
    await expect(
      withTenant(
        { orgId: orgA },
        async (tx) => {
          await auditRows(tx);
          throw new Error("handler failed");
        },
        database,
      ),
    ).rejects.toThrow("handler failed");
    expect(await auditRows(database)).toEqual([]);
  });

  // AC10: two requests in sequence on one connection for different organisations.
  it("the second tenant on a connection never sees the first tenant's rows", async () => {
    await withTenant({ orgId: orgA }, (tx) => auditRows(tx), database);
    const rows = await withTenant({ orgId: orgB }, (tx) => auditRows(tx), database);
    expect(new Set(rows.map((row) => row.org_id))).toEqual(new Set([orgB]));
  });

  // AC10: a rolled-back write leaves nothing behind.
  it("rolls back the handler's writes when it throws", async () => {
    await expect(
      withTenant(
        { orgId: orgA },
        async (tx) => {
          await insertAudit(tx, orgA, "rolled.back");
          throw new Error("abort");
        },
        database,
      ),
    ).rejects.toThrow("abort");
    const rows = await withTenant(
      { orgId: orgA },
      (tx) => auditRows(tx, sql`action = 'rolled.back'`),
      database,
    );
    expect(rows).toEqual([]);
  });

  // AC10
  it("rejects a malformed organisation id before touching the database", async () => {
    await expect(
      withTenant({ orgId: "' or 1=1 --" }, (tx) => auditRows(tx), database),
    ).rejects.toThrow(/invalid organisation id/);
  });

  // AC10 (review of foundation-06): a nested withTenant would run in a savepoint whose
  // transaction-local setting outlives it, switching the rest of the outer transaction to
  // another organisation. Nesting is refused, for any organisation.
  it.each([
    ["another organisation", () => orgB],
    ["the same organisation", () => orgA],
  ])("refuses to nest inside a tenant transaction (%s)", async (_label, inner) => {
    await expect(
      withTenant(
        { orgId: orgA },
        (tx) => withTenant({ orgId: inner() }, (inner) => auditRows(inner), tx as never),
        database,
      ),
    ).rejects.toThrow(/cannot be nested/);
  });

  // AC10: and after the refusal the outer transaction is still org A only.
  it("keeps the outer organisation after a refused nested call", async () => {
    const rows = await withTenant(
      { orgId: orgA },
      async (tx) => {
        await withTenant({ orgId: orgB }, (inner) => auditRows(inner), tx as never).catch(
          () => undefined,
        );
        return auditRows(tx);
      },
      database,
    );
    expect(new Set(rows.map((row) => row.org_id))).toEqual(new Set([orgA]));
  });

  // AC10 (review of foundation-07): a nested call on the pool (not the transaction) would run
  // on a second connection: not atomic with the outer work, and a pool-exhaustion risk.
  it("refuses a nested call that would open a second connection", async () => {
    await expect(
      withTenant({ orgId: orgA }, () => withTenant({ orgId: orgA }, auditRows, database), database),
    ).rejects.toThrow(/cannot be nested/);
  });
});

// subscriptions part 2: the options the organisation export reads its snapshot with.
describe("withTenant options", () => {
  it("runs read only at repeatable read, so a write is refused and the snapshot is stable", async () => {
    const seen = await withTenant(
      { orgId: orgA },
      async (tx) => {
        const { rows } = await tx.execute<{ level: string; ro: string }>(
          sql`select current_setting('transaction_isolation') as level,
                     current_setting('transaction_read_only') as ro`,
        );
        const before = await auditRows(tx);
        // A concurrent commit on another connection must stay invisible to this snapshot.
        const other = new Pool({ connectionString: appDatabaseUrl(), max: 1 });
        try {
          // A plain client, outside the tenant call tree: the org is set for its session.
          await other.query("select set_config('app.org_id', $1, false)", [orgA]);
          await other.query(
            `insert into audit_log (org_id, action, entity_type, entity_id)
             values ($1, 'concurrent.write', 'test', 'concurrent')`,
            [orgA],
          );
        } finally {
          await other.end();
        }
        const after = await auditRows(tx);
        return { settings: rows[0], same: before.length === after.length };
      },
      database,
      { readOnly: true, isolation: "repeatable read" },
    );
    expect(seen.settings).toEqual({ level: "repeatable read", ro: "on" });
    expect(seen.same).toBe(true);
    await expect(
      withTenant({ orgId: orgA }, (tx) => insertAudit(tx, orgA, "refused"), database, {
        readOnly: true,
      }),
    ).rejects.toMatchObject({ cause: { code: "25006" } });
  });

  it("defaults to a normal read committed transaction", async () => {
    const { rows } = await withTenant(
      { orgId: orgA },
      (tx) =>
        tx.execute<{ level: string; ro: string }>(
          sql`select current_setting('transaction_isolation') as level,
                     current_setting('transaction_read_only') as ro`,
        ),
      database,
    );
    expect(rows[0]).toEqual({ level: "read committed", ro: "off" });
  });
});
