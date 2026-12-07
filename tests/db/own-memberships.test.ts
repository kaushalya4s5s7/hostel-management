import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant, withUser } from "@/server/db/tenant";
import { appDatabaseUrl } from "../support/database";

/**
 * The own-memberships read path (identity-and-access-04, ADR-005 amendment): withUser() sets
 * `app.user_id` transaction-locally in a READ ONLY transaction, and the `own_memberships`
 * policies admit only that user's access rows, only while no organisation is set. Raw SQL as
 * app_rw, so layer 1 is bypassed; one connection, so "the same pooled connection" is literal.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 1 });
const database = drizzle({ client: pool, schema });

const run = randomUUID().slice(0, 8);
const orgA = randomUUID();
const orgB = randomUUID();
const alice = `alice-${run}`;
const bob = `bob-${run}`;
const property = randomUUID();
let aliceInA = "";

type MembershipRow = { org_id: string; user_id: string; role: string };

/** SQLSTATE 25006: cannot execute … in a read-only transaction. */
const READ_ONLY_SQL_TRANSACTION = "25006";

const memberships = sql`select org_id, user_id, role from memberships order by org_id, role`;

beforeAll(async () => {
  for (const [id, label] of [
    [orgA, "a"],
    [orgB, "b"],
  ] as const) {
    await database.execute(
      sql`insert into organizations (id, name, slug) values (${id}, ${"Org " + label}, ${`own-${label}-${run}`})`,
    );
  }
  for (const id of [alice, bob]) {
    await database.execute(
      sql`insert into "user" (id, name, email, email_verified) values (${id}, ${id}, ${`${id}@example.com`}, true)`,
    );
  }
  const insert = (orgId: string, userId: string, role: string, all = true) =>
    withTenant(
      { orgId },
      async (tx) => {
        const { rows } = await tx.execute<{ id: string }>(
          sql`insert into memberships (org_id, user_id, role, all_properties)
              values (${orgId}, ${userId}, ${role}, ${all}) returning id`,
        );
        return rows[0]!.id;
      },
      database,
    );
  aliceInA = await insert(orgA, alice, "warden", false);
  await insert(orgB, alice, "owner");
  await insert(orgA, bob, "owner");
  await insert(orgB, bob, "accountant");
  await withTenant(
    { orgId: orgA },
    (tx) =>
      tx.execute(
        sql`insert into properties (id, org_id, code, name, address, mode)
            values (${property}, ${orgA}, 'OWN-A', 'Own A', 'Somewhere', 'pg')`,
      ),
    database,
  );
  await withTenant(
    { orgId: orgA },
    (tx) =>
      tx.execute(
        sql`insert into membership_properties (org_id, membership_id, property_id)
            values (${orgA}, ${aliceInA}, ${property})`,
      ),
    database,
  );
});

afterAll(() => pool.end());

describe("withUser + own_memberships policies", () => {
  // AC8: the picker and landing need the user's organisations across tenants.
  it("inside withUser(alice) alice sees her memberships in every organisation, and only hers", async () => {
    const rows = await withUser(
      alice,
      async (tx) => (await tx.execute<MembershipRow>(memberships)).rows,
      database,
    );
    expect(rows.map((row) => [row.org_id, row.user_id, row.role]).sort()).toEqual(
      [
        [orgA, alice, "warden"],
        [orgB, alice, "owner"],
      ].sort(),
    );
  });

  // AC8: the property scope of her own memberships is readable too, nobody else's.
  it("inside withUser, membership_properties shows only the user's own scope rows", async () => {
    const mine = await withUser(
      alice,
      async (tx) =>
        (
          await tx.execute<{ membership_id: string }>(
            sql`select membership_id from membership_properties`,
          )
        ).rows,
      database,
    );
    expect(mine).toEqual([{ membership_id: aliceInA }]);
    const bobs = await withUser(
      bob,
      async (tx) => (await tx.execute(sql`select 1 from membership_properties`)).rows,
      database,
    );
    expect(bobs).toEqual([]);
  });

  // AC8: read-only: the transaction refuses any write, even to the user's own rows.
  it("refuses writes inside withUser", async () => {
    await expect(
      withUser(
        alice,
        (tx) =>
          tx.execute(sql`update memberships set all_properties = true where id = ${aliceInA}`),
        database,
      ),
    ).rejects.toMatchObject({ cause: { code: READ_ONLY_SQL_TRANSACTION } });
    await expect(
      withUser(
        alice,
        (tx) =>
          tx.execute(
            sql`insert into memberships (org_id, user_id, role) values (${orgA}, ${alice}, 'owner')`,
          ),
        database,
      ),
    ).rejects.toMatchObject({ cause: { code: READ_ONLY_SQL_TRANSACTION } });
  });

  // AC8: inside a tenant transaction the own-row policy is inert: the tenant boundary is
  // exactly as before (alice's org-B membership stays invisible from org A).
  it("inside withTenant(orgA) memberships of org B stay invisible", async () => {
    const rows = await withTenant(
      { orgId: orgA },
      async (tx) => (await tx.execute<MembershipRow>(memberships)).rows,
      database,
    );
    expect(new Set(rows.map((row) => row.org_id))).toEqual(new Set([orgA]));
  });

  // AC8: no setting → nothing, and the setting disappears at commit on a pooled connection.
  it("outside withUser no membership is visible, before and after a withUser on the same connection", async () => {
    expect((await database.execute(memberships)).rows).toEqual([]);
    await withUser(alice, (tx) => tx.execute(memberships), database);
    expect((await database.execute(memberships)).rows).toEqual([]);
    const { rows } = await database.execute<{ user_id: string }>(
      sql`select coalesce(current_setting('app.user_id', true), '') as user_id`,
    );
    expect(rows[0]?.user_id).toBe("");
  });

  // AC8: one request context per transaction: no nesting either way, no empty user id.
  it("refuses nesting withUser and withTenant in either order, and an empty user id", async () => {
    await expect(
      withUser(alice, () => withTenant({ orgId: orgA }, async () => 1, database), database),
    ).rejects.toThrow(/cannot be nested/);
    await expect(
      withTenant({ orgId: orgA }, () => withUser(alice, async () => 1, database), database),
    ).rejects.toThrow(/cannot be nested/);
    await expect(
      withUser(alice, () => withUser(bob, async () => 1, database), database),
    ).rejects.toThrow(/cannot be nested/);
    await expect(withUser("", async () => 1, database)).rejects.toThrow(/invalid user id/);
  });

  // AC8: in the database too: a savepoint inside withUser can't add an organisation.
  it("withTenant's statement refuses to set an organisation while a user is set", async () => {
    await expect(
      database.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.user_id', ${alice}, true)`);
        await withTenant({ orgId: orgA }, async () => 1, tx as unknown as typeof database);
      }),
    ).rejects.toThrow(/cannot be nested/);
  });
});
