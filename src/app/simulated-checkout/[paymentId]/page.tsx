import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { formatPaise } from "@/lib/money";
import { systemClock } from "@/server/adapters/clock";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import { getOwnPayment } from "@/server/payments";

export const metadata: Metadata = { title: "Simulated checkout", robots: { index: false } };

/**
 * The simulated provider's hosted checkout (spec "Simulated checkout", A114): the amount and
 * three buttons, Pay, Fail and "Pay and send twice". Only the signed-in payer sees it (404 for
 * anyone else, and when `PAYMENT_PROVIDER` isn't `simulated`). Opening it, with any query string,
 * changes nothing: the buttons post to the provider route, which sends a signed event to the
 * webhook handler (F8.3: no client-side success).
 */
export default async function SimulatedCheckoutPage({
  params,
}: PageProps<"/simulated-checkout/[paymentId]">) {
  if (env().PAYMENT_PROVIDER !== "simulated") notFound();
  const { paymentId } = await params;
  const ctx = await getPortalCtx();
  let payment;
  try {
    payment = await getOwnPayment(ctx, { paymentId });
  } catch (error) {
    if (error instanceof AppError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  if (payment.method !== "online" || payment.provider !== "simulated" || !payment.providerOrderId) {
    notFound();
  }
  const expired =
    payment.status !== "pending" ||
    (payment.expiresAt !== null && payment.expiresAt.getTime() <= systemClock.now().getTime());
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-6 px-4 py-10 outline-none"
    >
      <p className="text-sm text-muted-foreground">Simulated payment provider (no real money)</p>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">
        Pay {formatPaise(payment.amountPaise)}
      </h1>
      {expired ? (
        <p role="status" className="rounded-xl bg-muted px-4 py-3 text-sm">
          This payment has expired.
        </p>
      ) : (
        <form
          method="post"
          action={`/api/simulated-provider/checkout/${payment.providerOrderId}`}
          className="flex flex-col gap-3"
        >
          <Button type="submit" name="outcome" value="pay">
            Pay
          </Button>
          <Button type="submit" name="outcome" value="fail" variant="secondary">
            Fail
          </Button>
          <Button type="submit" name="outcome" value="pay_twice" variant="outline">
            Pay and send twice
          </Button>
        </form>
      )}
    </main>
  );
}
