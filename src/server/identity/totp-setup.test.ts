import { describe, expect, it } from "vitest";
import { totpSetupFromUri } from "./totp-setup";

const KEY = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA";
const URI = `otpauth://totp/Hostel%20Management:asha%40sunrise.example?secret=${KEY}&issuer=Hostel+Management&digits=6&period=30`;

describe("totpSetupFromUri (AC6 enrolment)", () => {
  // AC6: the QR code is an SVG rendered on the server, and it passes the CSP: no inline style
  // attribute, no script, no external reference.
  it("renders the URI as a CSP-safe SVG QR code", async () => {
    const { qrSvg } = await totpSetupFromUri(URI);
    expect(qrSvg.startsWith("<svg")).toBe(true);
    expect(qrSvg).toContain("<path");
    expect(qrSvg).not.toMatch(/style\s*=/i);
    expect(qrSvg).not.toMatch(/<script|href\s*=|on[a-z]+\s*=/i);
  });

  // AC6: the manual key is the URI's base32 secret, in groups of four for typing.
  it("gives the manual key in groups of four", async () => {
    const { manualKey } = await totpSetupFromUri(URI);
    expect(manualKey.replaceAll(" ", "")).toBe(KEY);
    expect(manualKey.split(" ").every((group) => group.length <= 4)).toBe(true);
  });

  // Only an authenticator URI for this product is rendered.
  it.each([
    ["not a URI", "hello"],
    ["another scheme", `https://evil.example/?secret=${KEY}`],
    ["HOTP", URI.replace("otpauth://totp/", "otpauth://hotp/")],
    ["no secret", URI.replace(`secret=${KEY}&`, "")],
    ["a secret that isn't base32", URI.replace(KEY, "not-base32!")],
    ["another issuer", URI.replace("issuer=Hostel+Management", "issuer=Evil")],
    ["far too long", `${URI}&x=${"a".repeat(2000)}`],
  ])("refuses %s", async (_label, uri) => {
    await expect(totpSetupFromUri(uri)).rejects.toThrow();
  });
});
