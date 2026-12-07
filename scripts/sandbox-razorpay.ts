/*
 * Razorpay test-mode sandbox (payments-and-ledger-04, AC17). Not part of `verify.sh` and not a
 * Vitest file: it needs real TEST keys in the environment and talks to Razorpay.
 *
 *   RAZORPAY_KEY_ID=rzp_test_… RAZORPAY_KEY_SECRET=… pnpm sandbox:razorpay [YYYY-MM-DD]
 *
 * It creates a Payment Link for Rs. 1 with the same notes the app sends and prints its URL, then
 * (with a date) prints the settlement rows of that day as the adapter normalises them. Use it to
 * record a real webhook body or recon response, scrub names, emails and phones, and commit it as
 * a fixture under tests/fixtures/razorpay/.
 */
import { randomUUID } from "node:crypto";
import { createRazorpayProvider } from "../src/server/adapters/payments/razorpay.ts";

const keyId = process.env.RAZORPAY_KEY_ID ?? "";
const keySecret = process.env.RAZORPAY_KEY_SECRET ?? "";
if (!keyId.startsWith("rzp_test_") || !keySecret) {
  console.error("Set RAZORPAY_KEY_ID (rzp_test_…) and RAZORPAY_KEY_SECRET: test keys only.");
  process.exit(1);
}

const provider = createRazorpayProvider({
  keyId,
  keySecret,
  webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET ?? "sandbox-only-secret-not-used-here",
});

const paymentId = randomUUID();
const checkout = await provider.createCheckout({
  orgId: randomUUID(),
  paymentId,
  amountPaise: 100,
  description: "Sandbox payment of Rs. 1",
  returnUrl: "http://localhost:3000/portal/payments/sandbox",
  expiresAt: new Date(Date.now() + 20 * 60_000),
});
console.log(`Payment link ${checkout.providerOrderId}: ${checkout.checkoutUrl}`);

const day = process.argv[2];
if (day) {
  const rows = await provider.fetchSettlements({ from: day, to: day });
  console.log(`${rows.length} settlement row(s) on ${day}`);
  for (const row of rows) console.log(JSON.stringify(row));
}
