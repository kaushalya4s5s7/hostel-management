/**
 * Calls one of Better Auth's routes from the browser. Rate-limited endpoints are always called
 * this way, never through a server action, so the HTTP rate limiter applies (retro R17).
 */
export type AuthCallResult =
  | { ok: true; data: unknown }
  | {
      ok: false;
      status: number;
      code: string | undefined;
      message: string | undefined;
      retryAfterSeconds: number | null;
    };

export async function postAuth(
  path: string,
  body: Record<string, unknown>,
): Promise<AuthCallResult> {
  let response: Response;
  try {
    response = await fetch(`/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
  } catch {
    return { ok: false, status: 0, code: undefined, message: undefined, retryAfterSeconds: null };
  }
  if (response.ok) return { ok: true, data: await response.json().catch(() => null) };
  const data = (await response.json().catch(() => null)) as {
    code?: string;
    message?: string;
  } | null;
  const retryAfter = Number(response.headers.get("retry-after"));
  return {
    ok: false,
    status: response.status,
    code: data?.code,
    message: data?.message,
    retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
  };
}

/** "Too many tries" with how long to wait, from Retry-After. */
export function tooManyTries(retryAfterSeconds: number | null): string {
  if (!retryAfterSeconds) return "Too many tries. Wait a few minutes, then try again.";
  const minutes = Math.ceil(retryAfterSeconds / 60);
  return `Too many tries. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

export const GENERIC_FAILURE = "Something went wrong. Please try again.";
