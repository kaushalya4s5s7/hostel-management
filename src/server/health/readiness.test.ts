import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FileStorage } from "../files";

const checkDatabase = vi.hoisted(() => vi.fn());
const putObject = vi.hoisted(() => vi.fn());
vi.mock("../db/client", () => ({ pool: () => ({}) }));
vi.mock("../db/health", () => ({ checkDatabase, READY_TIMEOUT_MS: 3000 }));
vi.mock("../files", () => ({ getStorage: () => ({ putObject }) }));

const { checkReadiness, checkStorage, resetStorageCheck, STORAGE_CHECK_TTL_MS, STORAGE_PROBE_KEY } =
  await import("./readiness");

const storage = { putObject } as unknown as FileStorage;

beforeEach(() => {
  resetStorageCheck();
  checkDatabase.mockReset();
  putObject.mockReset();
  checkDatabase.mockResolvedValue({ ok: true });
  putObject.mockResolvedValue(undefined);
});

describe("checkReadiness", () => {
  // AC4, release AC10
  it("is ready when the database and storage checks pass, with the 3 s bound", async () => {
    expect(await checkReadiness()).toEqual({
      ready: true,
      checks: { database: "ok", storage: "ok" },
    });
    expect(checkDatabase).toHaveBeenCalledWith(expect.anything(), 3000);
    expect(putObject).toHaveBeenCalledTimes(1);
    expect(putObject.mock.calls[0]![0]).toMatchObject({ key: STORAGE_PROBE_KEY });
  });

  // AC4
  it("is not ready, carrying the error for the log, when the database fails", async () => {
    const error = new Error("down");
    checkDatabase.mockResolvedValue({ ok: false, error });
    expect(await checkReadiness()).toEqual({
      ready: false,
      checks: { database: "failed", storage: "ok" },
      error,
    });
  });

  // release AC10
  it("is not ready when storage refuses the write", async () => {
    const error = new Error("AccessDenied");
    putObject.mockRejectedValue(error);
    expect(await checkReadiness()).toEqual({
      ready: false,
      checks: { database: "ok", storage: "failed" },
      error,
    });
  });
});

describe("checkStorage", () => {
  // release AC10
  it("writes one byte under the nil organisation's storage key", async () => {
    expect(await checkStorage(storage, 3000, 1_000)).toEqual({ ok: true });
    const input = putObject.mock.calls[0]![0] as { key: string; body: Uint8Array };
    expect(input.key).toBe(
      "org/00000000-0000-0000-0000-000000000000/00000000-0000-0000-0000-000000000000",
    );
    expect(input.body).toHaveLength(1);
  });

  // release AC10
  it("trusts a passed check for a minute, and never a failed one", async () => {
    await checkStorage(storage, 3000, 1_000);
    await checkStorage(storage, 3000, 1_000 + STORAGE_CHECK_TTL_MS - 1);
    expect(putObject).toHaveBeenCalledTimes(1);
    await checkStorage(storage, 3000, 1_000 + STORAGE_CHECK_TTL_MS);
    expect(putObject).toHaveBeenCalledTimes(2);

    putObject.mockRejectedValue(new Error("down"));
    const later = 1_000 + 3 * STORAGE_CHECK_TTL_MS;
    expect((await checkStorage(storage, 3000, later)).ok).toBe(false);
    expect((await checkStorage(storage, 3000, later + 1)).ok).toBe(false);
    expect(putObject).toHaveBeenCalledTimes(4);
  });

  // release AC10
  it("fails after its deadline when storage hangs", async () => {
    putObject.mockReturnValue(new Promise(() => {}));
    const result = await checkStorage(storage, 20, 1_000);
    expect(result.ok).toBe(false);
    expect(String((result as { error: unknown }).error)).toContain("timed out after 20 ms");
  });

  // release AC10
  it("reports a storage that throws at once as failed", async () => {
    putObject.mockImplementation(() => {
      throw new Error("putObject: not a storage key");
    });
    expect((await checkStorage(storage, 3000, 1_000)).ok).toBe(false);
  });
});
