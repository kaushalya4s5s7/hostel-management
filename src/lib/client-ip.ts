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

const ipv4 = z.ipv4();
const ipv6 = z.ipv6();

/** The eight 16-bit groups of an IPv6 address, as 4-digit lowercase hex. */
function ipv6Groups(address: string): string[] {
  let text = address.toLowerCase();
  // A trailing dotted IPv4 (`::ffff:1.2.3.4`) is two groups.
  const tail = text.slice(text.lastIndexOf(":") + 1);
  if (ipv4.safeParse(tail).success) {
    const [a = 0, b = 0, c = 0, d = 0] = tail.split(".").map(Number);
    text = `${text.slice(0, text.length - tail.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [left = "", right] = text.split("::");
  const head = left ? left.split(":") : [];
  const rest = right === undefined ? [] : right ? right.split(":") : [];
  const zeros: string[] = right === undefined ? [] : Array(8 - head.length - rest.length).fill("0");
  return [...head, ...zeros, ...rest].map((group) => group.padStart(4, "0"));
}

/**
 * The address a per-client limit counts, normalised the way Better Auth does for its own limits
 * (`normalizeIP` in @better-auth/core, not exported): an IPv4-mapped IPv6 address is its IPv4
 * address, and an IPv6 address counts as its /64, since one client can hold a whole /64.
 * Anything that is not an IP address comes back lowercased.
 */
export function throttleAddress(address: string): string {
  if (ipv4.safeParse(address).success || !ipv6.safeParse(address).success) {
    return address.toLowerCase();
  }
  const groups = ipv6Groups(address);
  if (groups.slice(0, 5).every((group) => group === "0000") && groups[5] === "ffff") {
    const [high = 0, low = 0] = [groups[6], groups[7]].map((group) =>
      Number.parseInt(group ?? "0", 16),
    );
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }
  return [...groups.slice(0, 4), "0000", "0000", "0000", "0000"].join(":");
}
