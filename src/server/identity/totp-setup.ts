import "server-only";
import QRCode from "qrcode";

/** The issuer every authenticator app shows for this product's TOTP entries (AC6). */
export const TOTP_ISSUER = "Hostel Management";

const MAX_URI_LENGTH = 512;
const BASE32 = /^[A-Z2-7]{16,128}$/;

export interface TotpSetup {
  /** An `<svg>` QR code: paths with presentation attributes only, so it passes the CSP. */
  qrSvg: string;
  /** The base32 key in groups of four, for typing into an authenticator by hand. */
  manualKey: string;
}

/**
 * The setup page's QR code and manual key for the `otpauth://` URI that Better Auth's
 * `/two-factor/enable` returned to the browser (AC6). Rendered on the server so no QR library
 * ships to the client and no canvas or data URL is needed. Only a TOTP URI of this product
 * with a base32 secret is rendered. The URI holds the secret: it is never logged.
 */
export async function totpSetupFromUri(uri: string): Promise<TotpSetup> {
  if (uri.length > MAX_URI_LENGTH) throw new Error("totp setup: URI too long");
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error("totp setup: not a URI");
  }
  if (parsed.protocol !== "otpauth:" || parsed.host !== "totp") {
    throw new Error("totp setup: not a TOTP URI");
  }
  const secret = parsed.searchParams.get("secret") ?? "";
  if (!BASE32.test(secret)) throw new Error("totp setup: the secret is not base32");
  if (parsed.searchParams.get("issuer") !== TOTP_ISSUER) {
    throw new Error("totp setup: unexpected issuer");
  }
  const qrSvg = await QRCode.toString(uri, { type: "svg", margin: 2, errorCorrectionLevel: "M" });
  return { qrSvg, manualKey: secret.match(/.{1,4}/g)?.join(" ") ?? secret };
}
