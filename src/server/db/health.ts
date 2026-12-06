import type { Pool } from "pg";

/** `/api/ready` answers within this bound even if the database hangs (doc 10 §10.1). */
export const READY_TIMEOUT_MS = 3000;

export type CheckResult = { ok: true } | { ok: false; error: unknown };

/** `select 1` with a hard deadline. The error is returned for the log, never for the client. */
export async function checkDatabase(pool: Pool, timeoutMs: number): Promise<CheckResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<CheckResult>((resolve) => {
    timer = setTimeout(
      () =>
        resolve({ ok: false, error: new Error(`database check timed out after ${timeoutMs} ms`) }),
      timeoutMs,
    );
  });
  const probe = pool.query("select 1").then(
    (): CheckResult => ({ ok: true }),
    (error: unknown): CheckResult => ({ ok: false, error }),
  );
  try {
    return await Promise.race([probe, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
