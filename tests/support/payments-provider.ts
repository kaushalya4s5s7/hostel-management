import type {
  Checkout,
  CheckoutRequest,
  PaymentProvider,
  ProviderEvent,
  ProviderSettlementRow,
} from "@/server/adapters/payments/types";
import { createSimulatedProvider } from "@/server/adapters/payments/simulated";

/**
 * A scripted payment provider for the payments tests: records what it was asked, answers
 * checkouts with a fixed shape, can be switched to fail, runs a check at the moment the app calls
 * it (the "no open transaction" assertion), and answers settlement fetches from a script. It
 * verifies and parses events like the simulated provider, so tests sign with `signSimulated`.
 */
export interface FakeProvider extends PaymentProvider {
  checkouts: CheckoutRequest[];
  fetches: { from: string; to: string }[];
  failCheckout: boolean;
  failSettlements: boolean;
  /** Runs inside `createCheckout`, before it answers. */
  onCheckout: (() => void) | null;
  settlements: ProviderSettlementRow[];
}

export const FAKE_SECRET = "fake-provider-webhook-secret-0123456789abcdef";

export function fakeProvider(): FakeProvider {
  const inner = createSimulatedProvider({ secret: FAKE_SECRET });
  const fake: FakeProvider = {
    ...inner,
    checkouts: [],
    fetches: [],
    failCheckout: false,
    failSettlements: false,
    onCheckout: null,
    settlements: [],
    async createCheckout(request: CheckoutRequest): Promise<Checkout> {
      fake.checkouts.push(request);
      fake.onCheckout?.();
      if (fake.failCheckout) throw new Error("provider down");
      return {
        providerOrderId: `fake_order_${request.paymentId}`,
        checkoutUrl: `https://checkout.fake.example/pay/${request.paymentId}`,
      };
    },
    async fetchSettlements(range) {
      fake.fetches.push(range);
      if (fake.failSettlements) throw new Error("provider down");
      return fake.settlements;
    },
    parseEvent(rawBody, headers): ProviderEvent {
      return inner.parseEvent(rawBody, headers);
    },
  };
  return fake;
}
