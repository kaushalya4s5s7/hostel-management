import { beforeEach, describe, expect, it, vi } from "vitest";

const checkReadiness = vi.hoisted(() => vi.fn());
const warn = vi.hoisted(() => vi.fn());
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/server/health/readiness", () => ({ checkReadiness }));
vi.mock("@/server/logger", () => ({ requestLogger: async () => ({ warn }) }));

const { GET } = await import("./route");

describe("GET /api/ready", () => {
  beforeEach(() => {
    checkReadiness.mockReset();
    warn.mockReset();
  });

  // AC4
  it("returns 200 with checks.database ok when the database answers", async () => {
    checkReadiness.mockResolvedValue({ ready: true, checks: { database: "ok" } });
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ready", checks: { database: "ok" } });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  // AC4
  it("returns 503 with checks.database failed, without the error text", async () => {
    const error = new Error("connect ECONNREFUSED 10.1.2.3:5432 password authentication failed");
    checkReadiness.mockResolvedValue({ ready: false, checks: { database: "failed" }, error });
    const response = await GET();
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ status: "not_ready", checks: { database: "failed" } });
    expect(text).not.toMatch(/ECONNREFUSED|10\.1\.2\.3|password/);
    // The detail goes to the log only.
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: error, reason: "READINESS_DATABASE_FAILED" }),
      expect.any(String),
    );
  });
});
