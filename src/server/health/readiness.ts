import "server-only";
import { pool } from "../db/client";
import { checkDatabase, READY_TIMEOUT_MS, type CheckResult } from "../db/health";
import { getStorage, type FileStorage } from "../files";

type Check = "ok" | "failed";
export type Readiness =
  | { ready: true; checks: { database: "ok"; storage: "ok" } }
  | { ready: false; checks: { database: Check; storage: Check }; error: unknown };

/**
 * The object the storage check writes: a storage key (so the bucket policy's `org/*` covers
 * it) under the nil organisation, which no tenant has. One byte, overwritten each time.
 */
export const STORAGE_PROBE_KEY =
  "org/00000000-0000-0000-0000-000000000000/00000000-0000-0000-0000-000000000000";
/** A storage check that passed is trusted this long, so `/api/ready` writes once a minute. */
export const STORAGE_CHECK_TTL_MS = 60_000;

let storageOkAt: number | undefined;

/** Writes the probe object with a hard deadline. The error is for the log, never the client. */
export async function checkStorage(
  storage: FileStorage,
  timeoutMs: number,
  now: number = Date.now(),
): Promise<CheckResult> {
  if (storageOkAt !== undefined && now - storageOkAt < STORAGE_CHECK_TTL_MS) return { ok: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<CheckResult>((resolve) => {
    timer = setTimeout(
      () =>
        resolve({ ok: false, error: new Error(`storage check timed out after ${timeoutMs} ms`) }),
      timeoutMs,
    );
  });
  const probe = Promise.resolve()
    .then(() =>
      storage.putObject({
        key: STORAGE_PROBE_KEY,
        body: new Uint8Array([49]),
        contentType: "text/plain",
      }),
    )
    .then(
      (): CheckResult => ({ ok: true }),
      (error: unknown): CheckResult => ({ ok: false, error }),
    );
  try {
    const result = await Promise.race([probe, deadline]);
    storageOkAt = result.ok ? now : undefined;
    return result;
  } finally {
    clearTimeout(timer);
  }
}

/** For tests: forget the last storage check. */
export function resetStorageCheck(): void {
  storageOkAt = undefined;
}

/** Every dependency `/api/ready` reports on (doc 03 §3.4): the database and file storage. */
export async function checkReadiness(): Promise<Readiness> {
  const [database, storage] = await Promise.all([
    checkDatabase(pool(), READY_TIMEOUT_MS),
    Promise.resolve()
      .then(() => checkStorage(getStorage(), READY_TIMEOUT_MS))
      .catch((error: unknown): CheckResult => ({ ok: false, error })),
  ]);
  if (database.ok && storage.ok) {
    return { ready: true, checks: { database: "ok", storage: "ok" } };
  }
  return {
    ready: false,
    checks: { database: database.ok ? "ok" : "failed", storage: storage.ok ? "ok" : "failed" },
    error: !database.ok ? database.error : !storage.ok ? storage.error : undefined,
  };
}
