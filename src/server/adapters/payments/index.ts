import "server-only";
import { env } from "../../env";
import { createSimulatedProvider, type SimulatedConfig } from "./simulated";
import type { PaymentProvider, ProviderName } from "./types";

export * from "./types";
export { createSimulatedProvider, signSimulated, SIMULATED_SIGNATURE_HEADER } from "./simulated";
export { signatureMatches, hmacHex } from "./signature";

let override: PaymentProvider | null = null;

/** For tests: use this provider instead of the configured one; `null` puts the real one back. */
export function setPaymentProviderForTests(provider: PaymentProvider | null): void {
  override = provider;
}

/**
 * The webhook secret: `PAYMENT_WEBHOOK_SECRET`, or (outside production, where it is optional)
 * one random secret per process, so the simulated checkout signs what its own route verifies.
 */
let processSecret: string | null = null;
export function webhookSecret(): string {
  const configured = env().PAYMENT_WEBHOOK_SECRET;
  if (configured) return configured;
  processSecret ??= `sim-${crypto.randomUUID()}-${crypto.randomUUID()}`;
  return processSecret;
}

/** The provider `PAYMENT_PROVIDER` selects (default `simulated`). */
export function getPaymentProvider(
  options: Pick<SimulatedConfig, "settleable"> = {},
): PaymentProvider {
  if (override) return override;
  const name: ProviderName = env().PAYMENT_PROVIDER;
  if (name === "simulated") return createSimulatedProvider({ secret: webhookSecret(), ...options });
  // Razorpay arrives with ticket 04 (registered below once built).
  throw new Error(`payment provider ${name} is not available`);
}
