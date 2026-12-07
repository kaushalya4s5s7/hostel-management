import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { demoEmail, seedDemo, type DemoSite } from "@/server/identity/demo";
import { mfaStatus } from "@/server/identity/mfa";
import { grantPlatformRole, PlatformGrantError } from "@/server/identity/platform-grant";
import { appDatabaseUrl } from "../support/database";

/**
 * `pnpm platform:grant <email> <role>` (identity-and-access-10, AC19), against the real database
 * as app_rw: the service, and the script itself for its exit codes and messages.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 2 });
const database = drizzle({ client: pool, schema });
const exec = promisify(execFile);

const run = randomUUID().slice(0, 8);
let counter = 0;
function freshEmail(label = "user"): string {
  counter += 1;
  return `${label}-${run}-${counter}@grant.example`;
}

async function createUser(verified = true, email = freshEmail()) {
  const userId = randomUUID();
  await database
    .insert(schema.user)
    .values({ id: userId, name: "Meera", email, emailVerified: verified });
  return { userId, email };
}

async function rolesOf(userId: string) {
  return database
    .select({ role: schema.platformRoles.role })
    .from(schema.platformRoles)
    .where(eq(schema.platformRoles.userId, userId));
}

/** `pnpm platform:grant …`, minus pnpm: the same node flags as package.json. */
async function runGrant(
  ...args: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await exec(
      process.execPath,
      ["--import", "./scripts/ts-paths.mjs", "scripts/platform-grant.ts", ...args],
      {
        cwd: process.cwd(),
        env: {
          PATH: process.env.PATH ?? "",
          DATABASE_URL: appDatabaseUrl(),
          BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-grant-tests",
          APP_ENV: "test",
          LOG_LEVEL: "warn",
          NODE_ENV: "test",
        },
      },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code: number; stdout: string; stderr: string };
    return { code: failure.code, stdout: failure.stdout, stderr: failure.stderr };
  }
}

afterAll(async () => {
  await pool.end();
});

describe("platform:grant", () => {
  // AC19
  it("grants a platform role to an existing verified user, and a second run changes nothing", async () => {
    const { userId, email } = await createUser();
    const first = await runGrant(email, "platform_admin");
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("Granted platform_admin");
    expect(await rolesOf(userId)).toEqual([{ role: "platform_admin" }]);

    const second = await runGrant(email, "platform_admin");
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("already holds platform_admin");
    expect(await rolesOf(userId)).toEqual([{ role: "platform_admin" }]);
  }, 30_000);

  // AC19
  it("exits non-zero with a message for an unknown email", async () => {
    const result = await runGrant(`nobody-${run}@grant.example`, "platform_admin");
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("No account has that email");
    // The message never echoes the address.
    expect(result.stderr).not.toContain(`nobody-${run}`);
  }, 30_000);

  it("exits non-zero for an unknown role and for wrong usage", async () => {
    const { email } = await createUser();
    const role = await runGrant(email, "owner");
    expect(role.code).toBe(1);
    expect(role.stderr).toContain("Unknown platform role");
    const usage = await runGrant(email);
    expect(usage.code).toBe(2);
    expect(usage.stderr).toContain("Usage: pnpm platform:grant");
  }, 30_000);

  it("refuses an unverified account", async () => {
    const { userId, email } = await createUser(false);
    await expect(grantPlatformRole(database, email, "support_operator", 12)).rejects.toMatchObject({
      reason: "NOT_VERIFIED",
    });
    expect(await rolesOf(userId)).toEqual([]);
  });

  it("refuses a shared demo account (one click opens it, with no second factor)", async () => {
    const site: DemoSite = {
      name: "Demo G",
      slug: `demo-g-${run}`,
      emailDomain: `g${run}.example`,
    };
    await seedDemo(database, site);
    const email = demoEmail("owner", site.emailDomain);
    const error = await grantPlatformRole(database, email, "platform_admin", 12).catch((e) => e);
    expect(error).toBeInstanceOf(PlatformGrantError);
    expect(error).toMatchObject({ reason: "DEMO_ACCOUNT" });
  });

  it("matches the email trimmed and in any case; a user may hold both roles", async () => {
    const { userId, email } = await createUser();
    await grantPlatformRole(database, `  ${email.toUpperCase()} `, "support_operator", 12);
    await grantPlatformRole(database, email, "platform_admin", 12);
    expect((await rolesOf(userId)).map((r) => r.role).sort()).toEqual([
      "platform_admin",
      "support_operator",
    ]);
  });

  it("makes TOTP mandatory and caps the user's existing sessions at the privileged limit", async () => {
    const { userId, email } = await createUser();
    // A member of a real organisation, so mfaStatus can read through withUser.
    const orgId = randomUUID();
    await database
      .insert(schema.organizations)
      .values({ id: orgId, name: `Grant PG ${run}`, slug: `grant-pg-${run}` });
    await withTenant(
      { orgId },
      (tx) => tx.insert(schema.memberships).values({ orgId, userId, role: "warden" }),
      database,
    );
    const createdAt = new Date(Date.now() - 13 * 3600_000);
    await database.insert(schema.session).values({
      id: randomUUID(),
      token: randomUUID(),
      userId,
      createdAt,
      expiresAt: new Date(Date.now() + 7 * 24 * 3600_000),
    });
    expect((await mfaStatus(database, userId)).required).toBe(false);

    const result = await grantPlatformRole(database, email, "platform_admin", 12);
    expect(result.granted).toBe(true);
    expect((await mfaStatus(database, userId)).required).toBe(true);
    const [row] = await database
      .select({ cap: schema.session.absoluteExpiresAt })
      .from(schema.session)
      .where(eq(schema.session.userId, userId));
    expect(row?.cap?.getTime()).toBe(createdAt.getTime() + 12 * 3600_000);
  });
});
