import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { addressThrottleKey, throttleKey } = await import("./throttle");

describe("addressThrottleKey", () => {
  // Retro R48: B1 (ticket 03) was fixed at the sign-up call site, and ticket 07, built at the
  // same time, keyed its limit on the raw address. The normalisation now lives in the key.
  it("counts one IPv6 /64, and an IPv4-mapped address with its IPv4 address, as one client", () => {
    expect(addressThrottleKey("x", "2001:db8:1:2::1")).toBe(
      addressThrottleKey("x", "2001:db8:1:2:ffff::9"),
    );
    expect(addressThrottleKey("x", "::ffff:198.51.100.7")).toBe(
      addressThrottleKey("x", "198.51.100.7"),
    );
    expect(addressThrottleKey("x", "2001:db8:1:2::1")).not.toBe(
      addressThrottleKey("x", "2001:db8:1:3::1"),
    );
  });

  it("keeps an unresolved address as one shared bucket, and scopes apart", () => {
    expect(addressThrottleKey("x", null)).toBe(addressThrottleKey("x", null));
    expect(addressThrottleKey("x", "198.51.100.7")).not.toBe(
      addressThrottleKey("y", "198.51.100.7"),
    );
    expect(addressThrottleKey("x", "198.51.100.7", "a")).toBe(
      throttleKey("x", "198.51.100.7", "a"),
    );
  });

  // R48 sensor: a raw `throttleKey` is only used where the address is already normalised
  // (Better Auth's getIP in auth.ts) or there is no address; every other limit goes through
  // addressThrottleKey.
  it("is the only way services outside auth.ts build a limit key", () => {
    const offenders = readdirSync("src/server", { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) => !["identity/throttle.ts", "identity/auth.ts"].includes(file))
      .filter((file) => /\bthrottleKey\(/.test(readFileSync(`src/server/${file}`, "utf8")));
    expect(offenders).toEqual([]);
  });
});
