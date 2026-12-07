import { Writable } from "node:stream";
import { DrizzleQueryError } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { DatabaseError } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { parsePagination } from "@/lib/pagination";

const lines = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock("./logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./logger")>();
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      for (const line of chunk.toString().split("\n").filter(Boolean)) {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      }
      done();
    },
  });
  const base = actual.createLogger({ level: "info", destination: stream });
  return { ...actual, requestLogger: async () => base.child({ requestId: "req-test-7" }) };
});

const { action, AppError, GENERIC_MESSAGE, route, statusOf } = await import("./errors");

const schema = z.strictObject({ name: z.string().trim().min(1), beds: z.number().int() });

/** What Next.js passes a route handler as its second argument. */
const routeContext = { params: Promise.resolve({}) };

beforeEach(() => {
  lines.length = 0;
});

describe("action()", () => {
  // AC7
  it("returns ok with the handler's data for valid input", async () => {
    const createRoom = action(schema, async (input) => ({ id: "r1", name: input.name }));
    expect(await createRoom({ name: "  A-101 ", beds: 2 })).toEqual({
      ok: true,
      data: { id: "r1", name: "A-101" },
    });
  });

  // AC7
  it("returns VALIDATION_FAILED with fieldErrors on a Zod failure, without calling the handler", async () => {
    const handler = vi.fn();
    const result = await action(schema, handler)({ name: "", beds: 1.5, extra: true });
    expect(handler).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("VALIDATION_FAILED");
    expect(result.error.fieldErrors?.name?.length).toBeGreaterThan(0);
    expect(result.error.fieldErrors?.beds?.length).toBeGreaterThan(0);
    // Unknown fields are rejected (doc 03 §3.2).
    expect(JSON.stringify(result.error)).toContain("extra");
  });

  // AC7
  it("maps an AppError to its code and user-facing message", async () => {
    const result = await action(schema, async () => {
      throw new AppError("NOT_FOUND", "That room does not exist.");
    })({ name: "A", beds: 1 });
    expect(result).toEqual({
      ok: false,
      error: { code: "NOT_FOUND", message: "That room does not exist." },
    });
  });

  // AC7
  it("turns an unexpected error into INTERNAL with a generic message, logged with the request id", async () => {
    const result = await action(schema, async () => {
      throw new Error('relation "rooms" violates constraint at 10.0.3.7:5432');
    })({ name: "A", beds: 1 });
    expect(result).toEqual({ ok: false, error: { code: "INTERNAL", message: GENERIC_MESSAGE } });
    expect(JSON.stringify(result)).not.toContain("10.0.3.7");

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: "error", requestId: "req-test-7", reason: "INTERNAL" });
    expect(JSON.stringify(lines[0])).toContain("10.0.3.7");
  });

  // AC7: Next.js signals redirect()/notFound() by throwing; they must not become INTERNAL.
  it.each([
    ["redirect", () => redirect("/elsewhere")],
    ["notFound", () => notFound()],
  ])("rethrows Next.js control flow (%s)", async (_name, signal) => {
    const run = action(schema, async () => signal());
    await expect(run({ name: "A", beds: 1 })).rejects.toThrow();
    expect(lines).toHaveLength(0);
  });
});

describe("route()", () => {
  const request = new Request("https://hostel.test/api/x");

  // AC7
  it("passes the handler's response through", async () => {
    const handler = route(async () => Response.json({ fine: true }));
    const response = await handler(request, routeContext);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ fine: true });
  });

  // AC7
  it("returns 500 {error: {code: INTERNAL, message}} on an unexpected error, logged", async () => {
    const response = await route(async () => {
      throw new Error("secret stack detail");
    })(request, routeContext);
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toEqual({ error: { code: "INTERNAL", message: GENERIC_MESSAGE } });
    expect(JSON.stringify(body)).not.toContain("secret stack detail");
    expect(lines[0]).toMatchObject({ requestId: "req-test-7", reason: "INTERNAL" });
  });

  // AC7
  it("maps an AppError to its HTTP status and envelope", async () => {
    const response = await route(async () => {
      throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
    })(request, routeContext);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: { code: "UNAUTHENTICATED", message: "Sign in to continue." },
    });
  });

  // AC7
  it("maps a Zod failure to 400 VALIDATION_FAILED with field details", async () => {
    const response = await route(async () => {
      schema.parse({ name: "", beds: 1 });
      return new Response(null);
    })(request, routeContext);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string; details: object } };
    expect(body.error.code).toBe("VALIDATION_FAILED");
    expect(body.error.details).toHaveProperty("name");
  });
});

describe("pagination through route()", () => {
  // AC13: invalid paging is a VALIDATION_FAILED response, not a 500.
  it("answers 400 VALIDATION_FAILED for pageSize=0", async () => {
    const list = route(async (request: Request) => {
      parsePagination(new URL(request.url).searchParams, { pageSize: 20, maxPageSize: 100 });
      return Response.json({ items: [] });
    });
    const response = await list(new Request("https://hostel.test/api/x?pageSize=0"), routeContext);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string; details: object } };
    expect(body.error.code).toBe("VALIDATION_FAILED");
    expect(body.error.details).toHaveProperty("pageSize");
  });
});

describe("statusOf", () => {
  // AC7: the HTTP mapping of doc 03 §3.6
  it.each([
    ["VALIDATION_FAILED", 400],
    ["UNAUTHENTICATED", 401],
    ["FORBIDDEN", 403],
    ["ORG_READ_ONLY", 403],
    ["NOT_FOUND", 404],
    ["CONFLICT", 409],
    ["RATE_LIMITED", 429],
    ["INTERNAL", 500],
    // identity-and-access (doc 03 §3.3): AC1, AC2
    ["EMAIL_TAKEN", 409],
    ["WEAK_PASSWORD", 400],
    // AC6: TOTP set-up required first (owner/admin), or turning it off refused
    ["MFA_REQUIRED", 403],
  ] as const)("%s → %i", (code, status) => {
    expect(statusOf(code)).toBe(status);
  });
});

/**
 * A failed insert as drizzle-orm 0.45 and pg report it: `DrizzleQueryError` (message
 * "Failed query: <sql>\nparams: <values>", `.query`, `.params`) wrapping pg's `DatabaseError`
 * (a unique violation whose `detail` quotes the key value).
 */
const EMAIL = "owner.leak@example.in";
const PASSWORD_HASH = "scrypt-hash-9f8e7d6c5b4a";
const SQL = 'insert into "users" ("email", "password_hash") values ($1, $2)';

function uniqueViolation(): DatabaseError {
  return Object.assign(
    new DatabaseError(
      'duplicate key value violates unique constraint "users_email_unique"',
      200,
      "error",
    ),
    {
      severity: "ERROR",
      code: "23505",
      detail: `Key (email)=(${EMAIL}) already exists.`,
      schema: "public",
      table: "users",
      constraint: "users_email_unique",
    },
  );
}

function failedQuery(): DrizzleQueryError {
  return new DrizzleQueryError(SQL, [EMAIL, PASSWORD_HASH], uniqueViolation());
}

describe("database errors in the log (AC6)", () => {
  // AC6: a failed query's parameters (email, password hash) never reach the log.
  it("action(): logs a failed query without its parameters or the key detail", async () => {
    const signUp = action(z.object({}), async () => {
      throw failedQuery();
    });
    expect(await signUp({})).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    expect(lines).toHaveLength(1);
    const text = JSON.stringify(lines[0]);
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain(PASSWORD_HASH);
    // Still useful: the error type, the SQL text, SQLSTATE, constraint and table of the cause.
    expect(text).toContain("DrizzleQueryError");
    expect(text).toContain("Failed query: ");
    expect(text).toContain('insert into \\"users\\"');
    const err = (lines[0] as { err: { cause: Record<string, unknown> } }).err;
    expect(err.cause).toMatchObject({
      code: "23505",
      constraint: "users_email_unique",
      table: "users",
    });
  });

  // AC6
  it("route(): logs a failed query without its parameters or the key detail", async () => {
    const response = await route(async () => {
      throw failedQuery();
    })(new Request("http://localhost/api/x"), routeContext);
    expect(response.status).toBe(500);
    const text = JSON.stringify(lines[0]);
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain(PASSWORD_HASH);
    expect(text).toContain("users_email_unique");
  });

  // AC6: a bare pg error (e.g. from `tx.execute`) keeps its code and constraint, not its detail.
  it("logs a bare pg unique violation without the key value in detail", async () => {
    const accept = action(z.object({}), async () => {
      throw uniqueViolation();
    });
    await accept({});
    const text = JSON.stringify(lines[0]);
    expect(text).not.toContain(EMAIL);
    expect(lines[0]).toMatchObject({
      err: { code: "23505", constraint: "users_email_unique", table: "users" },
    });
    expect(text).toContain("duplicate key value violates unique constraint");
  });

  // AC6: pg quotes the rejected value in "invalid input" messages.
  it("drops the value pg quotes in an invalid-input message", async () => {
    const lookup = action(z.object({}), async () => {
      throw Object.assign(
        new DatabaseError(`invalid input syntax for type uuid: "${EMAIL}"`, 100, "error"),
        { severity: "ERROR", code: "22P02" },
      );
    });
    await lookup({});
    const text = JSON.stringify(lines[0]);
    expect(text).not.toContain(EMAIL);
    expect(text).toContain("invalid input syntax for type uuid");
    expect(text).toContain("22P02");
  });
});
