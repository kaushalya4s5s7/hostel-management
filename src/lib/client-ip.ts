import { z } from "zod";

/**
 * The request header that carries the client's address to route handlers, server actions and
 * Better Auth. Only `src/proxy.ts` sets it: it overwrites (or removes) whatever the client
 * sent, so nothing downstream can be fooled by a forged value.
 */
export const CLIENT_IP_HEADER = "x-hm-client-ip";

const ip = z.union([z.ipv4(), z.ipv6()]);

/**
 * The client address from `x-forwarded-for`. Every proxy appends the address it received the
 * request from, so the trustworthy entries are the rightmost ones: the edge (CloudFront) appends
 * the viewer's address, and `trustedHops` proxies after it append theirs. Entries further left
 * came from the client and may be forged. Returns null when the chain is too short or the entry
 * is not an IP address: better no address than a guessed one.
 */
export function clientIpFromForwardedFor(
  forwardedFor: string | null,
  trustedHops: number,
): string | null {
  if (!forwardedFor) return null;
  const entries = forwardedFor
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const candidate = entries[entries.length - 1 - trustedHops];
  if (candidate === undefined) return null;
  return ip.safeParse(candidate).success ? candidate : null;
}
