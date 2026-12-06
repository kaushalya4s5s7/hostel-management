import { createServer, type Server, type Socket } from "node:net";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkDatabase, READY_TIMEOUT_MS } from "@/server/db/health";
import { appDatabaseUrl as testDatabaseUrl } from "../support/database";

describe("checkDatabase", () => {
  // AC4
  it("uses a 3 second bound in production", () => {
    expect(READY_TIMEOUT_MS).toBe(3000);
  });

  // AC4
  it("is ok against a live database", async () => {
    const pool = new Pool({ connectionString: testDatabaseUrl(), max: 1 });
    expect(await checkDatabase(pool, 3000)).toEqual({ ok: true });
    await pool.end();
  });

  // AC4
  it("fails, with the error for the log, when nothing listens", async () => {
    const pool = new Pool({ connectionString: "postgres://x:y@127.0.0.1:1/none", max: 1 });
    const result = await checkDatabase(pool, 3000);
    expect(result.ok).toBe(false);
    expect(result.ok ? undefined : result.error).toBeInstanceOf(Error);
    await pool.end();
  });

  describe("against a server that accepts connections and never answers", () => {
    let server: Server;
    let port: number;
    const sockets = new Set<Socket>();
    beforeAll(async () => {
      server = createServer((socket) => sockets.add(socket));
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      port = (server.address() as { port: number }).port;
    });
    afterAll(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    // AC4: a slow database times out instead of hanging the readiness probe.
    it("gives up at the timeout", async () => {
      // No connect timeout on this pool: only checkDatabase's own deadline can end the wait.
      const pool = new Pool({ connectionString: `postgres://x:y@127.0.0.1:${port}/none`, max: 1 });
      const started = Date.now();
      const result = await checkDatabase(pool, 300);
      const elapsed = Date.now() - started;
      expect(result.ok).toBe(false);
      expect(elapsed).toBeGreaterThanOrEqual(290);
      expect(elapsed).toBeLessThan(1000);
      void pool.end().catch(() => {});
    });
  });
});
