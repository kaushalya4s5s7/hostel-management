import { describe, expect, it } from "vitest";
import { CLIENT_IP_HEADER, clientIpFromForwardedFor } from "./client-ip";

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
