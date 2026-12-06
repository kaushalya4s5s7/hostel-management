import { describe, expect, it, vi } from "vitest";

const Pool = vi.hoisted(() =>
  vi.fn(function (this: Record<string, unknown>, options: unknown) {
    this.options = options;
  }),
);
vi.mock("pg", () => ({ Pool }));
vi.mock("../env", () => ({
  env: () => ({
    DATABASE_URL: "postgres://app_rw:x@db.internal:5432/hostel",
    DB_POOL_MAX: 7,
    DB_STATEMENT_TIMEOUT_MS: 12_000,
  }),
}));

const { pool } = await import("./client");

describe("database pool", () => {
  // AC4 / N-limits: the pool's size and timeouts come from env (doc 02 §2.5), and a hung
  // database frees its connection instead of exhausting the pool.
  it("is configured from env, with connect, statement and query timeouts", () => {
    pool();
    expect(Pool).toHaveBeenCalledOnce();
    expect(Pool.mock.calls[0]?.[0]).toMatchObject({
      connectionString: "postgres://app_rw:x@db.internal:5432/hostel",
      max: 7,
      connectionTimeoutMillis: 3000,
      statement_timeout: 12_000,
      query_timeout: 13_000,
    });
    // AC18: a local URL (no sslmode) connects without TLS; tls.test.ts covers verify-full.
    expect(Pool.mock.calls[0]?.[0]).not.toHaveProperty("ssl");
  });

  // One pool per server instance.
  it("is created once", () => {
    expect(pool()).toBe(pool());
  });
});
