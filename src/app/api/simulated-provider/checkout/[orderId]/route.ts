import { randomUUID } from "node:crypto";
import {
  SIMULATED_SIGNATURE_HEADER,
  getPaymentProvider,
  signSimulated,
  webhookSecret,
} from "@/server/adapters/payments";
import { AppError, route } from "@/server/errors";
import { env } from "@/server/env";
import { getPortalRouteCtx } from "@/server/identity";
import { getOwnPayment, handleWebhook } from "@/server/payments";

const noStore = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const notFound = () =>
  Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that." } },
    { status: 404, headers: noStore },
  );

/**
 * `POST /api/simulated-provider/checkout/:orderId` (spec "Simulated checkout", A114): the
 * simulated provider's Pay, Fail and "Pay and send twice" buttons. The signed-in payer's own
 * pending payment only (404 for anyone else and when `PAYMENT_PROVIDER` isn't `simulated`). It
 * builds the provider event, signs it with the webhook secret and hands the signed body to the
 * same webhook handler the route uses, in process, then answers 303 to the return page, which
 * only shows the status.
 */
export const POST = route(
  async (request: Request, ctx: RouteContext<"/api/simulated-provider/checkout/[orderId]">) => {
    if (env().PAYMENT_PROVIDER !== "simulated") return notFound();
    try {
      const { orderId } = await ctx.params;
      const paymentId = orderId.replace(/^sim_order_/, "");
      const portal = await getPortalRouteCtx();
      const payment = await getOwnPayment(portal, { paymentId });
      if (payment.providerOrderId !== orderId) return notFound();
      if (
        payment.status !== "pending" ||
        (payment.expiresAt && payment.expiresAt.getTime() <= Date.now())
      ) {
        return Response.json(
          { error: { code: "CONFLICT", message: "This payment has expired." } },
          { status: 409, headers: noStore },
        );
      }
      const form = await request.formData();
      const outcome = String(form.get("outcome") ?? "");
      if (!["pay", "fail", "pay_twice"].includes(outcome)) return notFound();
      const body = {
        id: `sim_evt_${randomUUID()}`,
        type: outcome === "fail" ? "payment.failed" : "payment.succeeded",
        orgId: portal.orgId,
        paymentId,
        orderId,
        providerPaymentId: outcome === "fail" ? null : `sim_pay_${paymentId}`,
        amountPaise: outcome === "fail" ? null : payment.amountPaise,
        reasonCode: outcome === "fail" ? "DECLINED" : null,
      };
      const raw = new TextEncoder().encode(JSON.stringify(body));
      const headers = new Headers({
        [SIMULATED_SIGNATURE_HEADER]: signSimulated(webhookSecret(), raw),
      });
      const provider = getPaymentProvider();
      const calls = outcome === "pay_twice" ? 2 : 1;
      for (let i = 0; i < calls; i += 1) {
        await handleWebhook(raw, headers, {
          provider,
          requestId: request.headers.get("x-request-id"),
        });
      }
      return new Response(null, {
        status: 303,
        headers: { ...noStore, location: `/portal/payments/${paymentId}` },
      });
    } catch (error) {
      if (error instanceof AppError && error.code !== "INTERNAL") return notFound();
      throw error;
    }
  },
);
