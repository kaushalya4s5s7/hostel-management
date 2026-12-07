import { getPaymentProvider } from "@/server/adapters/payments";
import { route } from "@/server/errors";
import { env } from "@/server/env";
import { handleWebhook, WEBHOOK_MAX_BYTES } from "@/server/payments";

export const runtime = "nodejs";

const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const reply = (status: number, body?: unknown) =>
  body === undefined
    ? new Response(null, { status, headers })
    : Response.json(body, { status, headers });

/** The body, or null as soon as it passes `max` bytes: the stream is cancelled, never buffered whole. */
async function readCapped(request: Request, max: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/**
 * `POST /api/webhooks/payments/:provider` (doc 03 §3.4, F8.3, AC13 to AC15): the payment
 * provider's callback. No session: the HMAC on the raw bytes is the authentication. Only the
 * provider `PAYMENT_PROVIDER` selects is live (any other name is 404). 200 `{"status":
 * "applied" | "no_change" | "duplicate" | "ignored"}`, 400 (malformed or over 64 KB), 401 (bad or
 * missing signature). It never calls the provider; the body is never logged or stored.
 */
export const POST = route(
  async (request: Request, ctx: RouteContext<"/api/webhooks/payments/[provider]">) => {
    const { provider } = await ctx.params;
    if (provider !== env().PAYMENT_PROVIDER) return reply(404, { error: { code: "NOT_FOUND" } });
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > WEBHOOK_MAX_BYTES) return reply(400, { error: { code: "VALIDATION_FAILED" } });
    const raw = await readCapped(request, WEBHOOK_MAX_BYTES);
    if (!raw) return reply(400, { error: { code: "VALIDATION_FAILED" } });
    const result = await handleWebhook(raw, request.headers, {
      provider: getPaymentProvider(),
      clientIp: request.headers.get("x-hm-client-ip"),
      requestId: request.headers.get("x-request-id"),
    });
    if (result.httpStatus === 401) return reply(401, { error: { code: "UNAUTHENTICATED" } });
    if (result.httpStatus === 400) return reply(400, { error: { code: "VALIDATION_FAILED" } });
    return reply(200, { status: result.status });
  },
);

const refused = route(async () => reply(405, { error: { code: "METHOD_NOT_ALLOWED" } }));
export const GET = refused;
export const PUT = refused;
export const PATCH = refused;
export const DELETE = refused;
