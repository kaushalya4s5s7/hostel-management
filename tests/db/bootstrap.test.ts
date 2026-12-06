import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootstrapOptionsFromEnv, verifyRoles } from "../../scripts/db/bootstrap";
import { adminDatabaseUrl } from "../support/database";

describe("role bootstrap verification (review of foundation-06)", () => {
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  beforeAll(() => admin.connect());
  afterAll(async () => {
    await admin.query("drop role if exists bootstrap_probe_bypass, bootstrap_probe_member");
    await admin.end();
  });

  // AC9
  it("accepts the bootstrapped roles", async () => {
    await expect(verifyRoles(admin)).resolves.toBeUndefined();
  });

  // AC9: an RDS master cannot remove BYPASSRLS, so bootstrap must refuse rather than say "ready".
  it("refuses a role that can bypass RLS", async () => {
    await admin.query("drop role if exists bootstrap_probe_bypass");
    await admin.query("create role bootstrap_probe_bypass bypassrls");
    await expect(verifyRoles(admin, ["bootstrap_probe_bypass"])).rejects.toThrow(
      /bootstrap_probe_bypass.*bypassrls/,
    );
  });

  // AC9: membership would inherit another role's privileges (e.g. the owner's).
  it("refuses a role that is a member of another role", async () => {
    await admin.query("drop role if exists bootstrap_probe_member");
    await admin.query("create role bootstrap_probe_member");
    await admin.query("grant migrator to bootstrap_probe_member");
    await expect(verifyRoles(admin, ["bootstrap_probe_member"])).rejects.toThrow(
      /bootstrap_probe_member.*member of migrator/,
    );
  });
});

describe("bootstrap options", () => {
  // Weak default passwords could reach a real database through a localhost tunnel.
  it("requires explicit passwords, even for localhost", () => {
    expect(() =>
      bootstrapOptionsFromEnv({
        DATABASE_ADMIN_URL: "postgres://postgres:x@127.0.0.1:5433/hostel",
      }),
    ).toThrow(/MIGRATOR_PASSWORD and APP_RW_PASSWORD are required/);
  });

  it("requires the admin URL", () => {
    expect(() => bootstrapOptionsFromEnv({ MIGRATOR_PASSWORD: "a", APP_RW_PASSWORD: "b" })).toThrow(
      /DATABASE_ADMIN_URL is required/,
    );
  });

  it("reads all three", () => {
    expect(
      bootstrapOptionsFromEnv({
        DATABASE_ADMIN_URL: "postgres://a@h/d",
        MIGRATOR_PASSWORD: "m",
        APP_RW_PASSWORD: "p",
      }),
    ).toEqual({ url: "postgres://a@h/d", migratorPassword: "m", appPassword: "p" });
  });
});
