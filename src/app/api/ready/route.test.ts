import { beforeEach, describe, expect, it, vi } from "vitest";

const checkReadiness = vi.hoisted(() => vi.fn());
const warn = vi.hoisted(() => vi.fn());
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/server/health/readiness", () => ({ checkReadiness }));
vi.mock("@/server/logger", () => ({ requestLogger: async () => ({ warn, error: vi.fn() }) }));

const { GET } = await import("./route");
const request = new Request("https://hostel.test/api/ready");
/** What Next.js passes a route handler as its second argument. */
const routeContext = { params: Promise.resolve({}) };

describe("GET /api/ready", () => {
  beforeEach(() => {
    checkReadiness.mockReset();
    warn.mockReset();
  });

  // AC4
  it("returns 200 with checks.database ok when the database answers", async () => {
    checkReadiness.mockResolvedValue({
      ready: true,
      checks: { database: "ok", storage: "ok" },
    });
    const response = await GET(request, routeContext);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "ready",
      checks: { database: "ok", storage: "ok" },
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  // AC4
  it("returns 503 with checks.database failed, without the error text", async () => {
    const error = new Error("connect ECONNREFUSED 10.1.2.3:5432 password authentication failed");
    checkReadiness.mockResolvedValue({
      ready: false,
      checks: { database: "failed", storage: "ok" },
      error,
    });
    const response = await GET(request, routeContext);
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      status: "not_ready",
      checks: { database: "failed", storage: "ok" },
    });
    expect(text).not.toMatch(/ECONNREFUSED|10\.1\.2\.3|password/);
    // The detail goes to the log only.
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: error, reason: "READINESS_DATABASE_FAILED" }),
      expect.any(String),
    );
  });

  // release AC10: storage is a dependency too.
  it("returns 503 with checks.storage failed when only the storage check fails", async () => {
    const error = new Error("AccessDenied: arn:aws:s3:::bucket-name");
    checkReadiness.mockResolvedValue({
      ready: false,
      checks: { database: "ok", storage: "failed" },
      error,
    });
    const response = await GET(request, routeContext);
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      status: "not_ready",
      checks: { database: "ok", storage: "failed" },
    });
    expect(text).not.toMatch(/AccessDenied|bucket-name/);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: error, reason: "READINESS_STORAGE_FAILED" }),
      expect.any(String),
    );
  });

  // AC4 / AC7 (review of foundation-05): an unexpected failure is the error envelope, not
  // Next's default page.
  it("answers 500 with the error envelope when the check itself throws", async () => {
    checkReadiness.mockRejectedValue(new Error("env broke: DATABASE_URL"));
    const response = await GET(request, routeContext);
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject({ error: { code: "INTERNAL" } });
    expect(body).not.toContain("DATABASE_URL");
  });
});
