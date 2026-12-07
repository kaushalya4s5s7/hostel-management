"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import { startOnlinePayment, type StartedOnlinePayment } from "@/server/payments";

const anyInput = z.looseObject({});

const start = action(anyInput, async (input) =>
  startOnlinePayment(await getPortalCtx(), input as never),
);

/**
 * `startOnlinePayment` (`payment.record` ◐): the resident pays some or all of their open
 * invoices through the provider. Returns the checkout URL for the client to navigate to. Errors
 * `NOTHING_DUE`, `PROVIDER_UNAVAILABLE`, `VALIDATION_FAILED`, `FORBIDDEN` (staff), `ORG_READ_ONLY`.
 */
export async function startOnlinePaymentAction(
  input: unknown,
): Promise<Result<StartedOnlinePayment>> {
  return start(input);
}
