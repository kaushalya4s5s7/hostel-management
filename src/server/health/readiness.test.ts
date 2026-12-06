import { describe, expect, it, vi } from "vitest";

const checkDatabase = vi.hoisted(() => vi.fn());
vi.mock("../db/client", () => ({ pool: () => ({}) }));
vi.mock("../db/health", () => ({ checkDatabase, READY_TIMEOUT_MS: 3000 }));

const { checkReadiness } = await import("./readiness");

describe("checkReadiness", () => {
  // AC4
  it("is ready when the database check passes, with the 3 s bound", async () => {
    checkDatabase.mockResolvedValue({ ok: true });
    expect(await checkReadiness()).toEqual({ ready: true, checks: { database: "ok" } });
    expect(checkDatabase).toHaveBeenCalledWith(expect.anything(), 3000);
  });

  // AC4
  it("is not ready, carrying the error for the log, when it fails", async () => {
    const error = new Error("down");
    checkDatabase.mockResolvedValue({ ok: false, error });
    expect(await checkReadiness()).toEqual({
      ready: false,
      checks: { database: "failed" },
      error,
    });
  });
});
