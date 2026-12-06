/**
 * Better Auth's own per-IP limiter answers 429 with `X-Retry-After` only; the API contract
 * (doc 03 §3.6, `RATE_LIMITED`) promises the standard `Retry-After` on every 429.
 */
export function withRetryAfter(response: Response): Response {
  if (response.status !== 429 || response.headers.has("retry-after")) return response;
  const seconds = response.headers.get("x-retry-after");
  if (!seconds) return response;
  const headers = new Headers(response.headers);
  headers.set("Retry-After", seconds);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
