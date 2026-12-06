import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connection = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("next/server", () => ({ connection }));

const { GET } = await import("./route");

describe("GET /api/health", () => {
  beforeEach(() => connection.mockClear());
  afterEach(() => vi.unstubAllEnvs());

  // AC3
  it("returns 200 {status: ok}", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  // AC3
  it("answers even when the database is unreachable (no dependency checks)", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://nobody:x@127.0.0.1:1/none");
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  // AC3: a prerendered (static) health response would be served by the CDN even with the
  // server down, so the handler must opt into request-time rendering.
  it("is rendered per request, never prerendered", async () => {
    await GET();
    expect(connection).toHaveBeenCalledOnce();
  });
});
