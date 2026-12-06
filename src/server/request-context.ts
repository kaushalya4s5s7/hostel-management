import "server-only";
import { headers } from "next/headers";
import { REQUEST_ID_HEADER } from "@/lib/request-id";

/**
 * The id `src/proxy.ts` forwarded for the current request, or null outside a request (jobs,
 * scripts), where `headers()` throws.
 */
export async function currentRequestId(): Promise<string | null> {
  try {
    return (await headers()).get(REQUEST_ID_HEADER);
  } catch {
    return null;
  }
}
