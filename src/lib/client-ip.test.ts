import { describe, expect, it } from "vitest";
import { getIP } from "better-auth/api";
import { CLIENT_IP_HEADER, clientIpFromForwardedFor, throttleAddress } from "./client-ip";

describe("clientIpFromForwardedFor", () => {
  // AC4: per account + IP limits need the real client address behind the edge.
  it("takes the last address when no proxy after the edge appends one", () => {
    expect(clientIpFromForwardedFor("203.0.113.7", 0)).toBe("203.0.113.7");
    // A client-supplied prefix is ignored: only the edge's own entry counts.
    expect(clientIpFromForwardedFor("10.9.9.9, 203.0.113.7", 0)).toBe("203.0.113.7");
  });

  // AC4
  it("skips the configured number of trusted hops from the right", () => {
    expect(clientIpFromForwardedFor("1.1.1.1, 203.0.113.7, 130.176.0.1", 1)).toBe("203.0.113.7");
    expect(clientIpFromForwardedFor("203.0.113.7, 130.176.0.1, 10.0.0.2", 2)).toBe("203.0.113.7");
  });

  // AC4: a spoofed or short chain gives no address rather than a guessed one.
  it("returns null when the chain is shorter than the hops or the entry is not an IP", () => {
    expect(clientIpFromForwardedFor("130.176.0.1", 1)).toBeNull();
    expect(clientIpFromForwardedFor(null, 0)).toBeNull();
    expect(clientIpFromForwardedFor("", 0)).toBeNull();
    expect(clientIpFromForwardedFor("not-an-ip", 0)).toBeNull();
    expect(clientIpFromForwardedFor("203.0.113.7, unknown", 0)).toBeNull();
  });

  // AC4
  it("accepts IPv6", () => {
    expect(clientIpFromForwardedFor("2001:db8::1", 0)).toBe("2001:db8::1");
  });

  it("names a header the proxy owns", () => {
    expect(CLIENT_IP_HEADER).toBe("x-hm-client-ip");
  });
});

describe("throttleAddress", () => {
  // AC4: one IPv6 client controls a whole /64, so per-address limits count the /64.
  it("puts two addresses in one IPv6 /64 in one bucket", () => {
    expect(throttleAddress("2001:db8:1:2::1")).toBe(throttleAddress("2001:db8:1:2:ffff:abcd:0:9"));
    expect(throttleAddress("2001:DB8:1:2::1")).toBe(throttleAddress("2001:db8:1:2::1"));
  });

  // AC4
  it("keeps different IPv6 /64s apart", () => {
    expect(throttleAddress("2001:db8:1:2::1")).not.toBe(throttleAddress("2001:db8:1:3::1"));
  });

  // AC4: an IPv4-mapped IPv6 address is that IPv4 client.
  it("treats an IPv4-mapped IPv6 address as the IPv4 address", () => {
    expect(throttleAddress("::ffff:1.2.3.4")).toBe("1.2.3.4");
    expect(throttleAddress("1.2.3.4")).toBe("1.2.3.4");
  });

  // AC4: sign-in (Better Auth's getIP) and sign-up must count the same client the same way.
  it("matches Better Auth's own normalisation", () => {
    const options = { advanced: { ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } } };
    for (const address of [
      "203.0.113.7",
      "::ffff:1.2.3.4",
      "::ffff:0102:0304",
      "2001:db8::1",
      "2001:DB8:aa:bb:cc:dd:ee:ff",
      "fe80::1",
      "::1",
    ]) {
      const viaLibrary = getIP(new Headers({ [CLIENT_IP_HEADER]: address }), options);
      expect(throttleAddress(address), address).toBe(viaLibrary);
    }
  });
});
