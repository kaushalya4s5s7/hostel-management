import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { enqueue } from "@/server/jobs/queue";
import { adminDatabaseUrl, appDatabaseUrl } from "../support/database";
import { database, newOrg, pool, type Org } from "../support/inventory";

/**
 * `POST /api/jobs/run` (billing-01, AC2): the bearer secret, 401 with nothing touched, 404 with
 * no secret configured, 405 for other methods, and due jobs run on the right bearer.
 */
vi.mock("next/server", () => ({ connection: async () => {} }));
// The route's runner should know only the types these tests register: the real handlers would
// also claim other test files' jobs of other organisations (the route walks every organisation).
vi.mock("@/server/jobs/handlers", () => ({}));

const SECRET = "route-test-job-runner-secret-0123456789abcdef";
let org: Org;
let admin: Client;

beforeAll(async () => {
  org = await newOrg("jobsroute");
  admin = new Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
});
afterAll(async () => {
  await admin.end();
  await pool.end();
});
afterEach(() => vi.unstubAllEnvs());

/** A fresh copy of the route module under the given environment (env() caches on first use). */
async function loadRoute(secret: string | undefined) {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", appDatabaseUrl());
  vi.stubEnv("APP_ENV", "test");
  vi.stubEnv("JOB_RUNNER_SECRET", secret ?? "");
  vi.stubEnv("JOB_BATCH_SECONDS", "5");
  return import("@/app/api/jobs/run/route");
}

const call = (
  handler: (request: Request, ctx: unknown) => Promise<Response> | Response,
  auth?: string,
) =>
  handler(
    new Request("http://localhost/api/jobs/run", {
      method: "POST",
      headers: auth === undefined ? {} : { authorization: auth },
    }),
    undefined,
  );

async function dueJob(type: string): Promise<string> {
  return withTenant(org, (tx) => enqueue(tx, { orgId: org.orgId, type, maxAttempts: 3 }), database);
}
const statusOf = async (id: string) =>
  (await admin.query<{ status: string }>("select status from jobs where id = $1", [id])).rows[0]!
    .status;

describe("POST /api/jobs/run (AC2)", () => {
  // AC2
  it("runs due jobs with the right bearer and answers {processed, remaining}", async () => {
    const type = `test.route${randomUUID().slice(0, 6).replace(/[0-9]/g, "x")}`;
    const ran: string[] = [];
    // The route imports a fresh runner, so register on that module graph's registry.
    const { POST } = await loadRoute(SECRET);
    const registry = await import("@/server/jobs/registry");
    registry.registerJob(type, async (_tx, job) => {
      ran.push(job.id);
      return { done: true };
    });
    const id = await dueJob(type);
    const response = await call(POST, `Bearer ${SECRET}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { processed: number; remaining: number };
    expect(body.processed).toBeGreaterThanOrEqual(1);
    expect(typeof body.remaining).toBe("number");
    expect(ran).toContain(id);
    expect(await statusOf(id)).toBe("succeeded");
    expect(response.headers.get("cache-control")).toBe("no-store");
    // The route runs the real runner over every organisation in the shared test database, which
    // grows with each feature's tests: the default 5 s was too short in full runs (retro R80).
  }, 30_000);

  // AC2
  it.each([
    ["a wrong secret", "Bearer not-the-secret-not-the-secret-not-the-secret"],
    ["a wrong scheme", `Basic ${SECRET}`],
    ["an empty bearer", "Bearer "],
    ["the secret without a scheme", SECRET],
    ["no header", undefined],
  ])("answers 401 and touches no job for %s", async (_label, auth) => {
    const { POST } = await loadRoute(SECRET);
    const registry = await import("@/server/jobs/registry");
    let ran = 0;
    const type = "test.untouched";
    registry.registerJob(type, async () => {
      ran += 1;
      return { done: true };
    });
    const id = await dueJob(type);
    const response = await call(POST, auth);
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "UNAUTHENTICATED",
    );
    expect(ran).toBe(0);
    expect(await statusOf(id)).toBe("queued");
  });

  // AC2
  it("answers 404 when no JOB_RUNNER_SECRET is configured, whatever the header", async () => {
    const { POST } = await loadRoute(undefined);
    const id = await dueJob("test.nosecret");
    for (const auth of [`Bearer ${SECRET}`, undefined, "Bearer "]) {
      expect((await call(POST, auth)).status).toBe(404);
    }
    expect(await statusOf(id)).toBe("queued");
  });

  // AC2
  it("answers 405 for any other method", async () => {
    const route = await loadRoute(SECRET);
    for (const handler of [route.GET, route.PUT, route.PATCH, route.DELETE]) {
      const response = await call(handler, `Bearer ${SECRET}`);
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }
  });

  // AC2
  it("declares a duration that covers the batch", async () => {
    const route = await loadRoute(SECRET);
    expect(route.maxDuration).toBeGreaterThanOrEqual(50 + 15);
  });
});
