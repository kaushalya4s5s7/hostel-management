/** The correlation header set by `src/proxy.ts` on every request and response (A3). */
export const REQUEST_ID_HEADER = "x-request-id";

/** What a client may send: short, ASCII, no characters that could forge a log line. */
const VALID_REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Keep a well-formed incoming id (so a caller can correlate), otherwise mint a new one. */
export function resolveRequestId(incoming: string | null | undefined): string {
  return incoming && VALID_REQUEST_ID.test(incoming) ? incoming : crypto.randomUUID();
}
