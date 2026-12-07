/**
 * Response security headers (doc 06 §6.6, spec foundation AC15). Pure: the proxy supplies the
 * per-request nonce and the mode.
 *
 * - `production`: deployed over HTTPS (APP_ENV=production): HSTS and upgrade-insecure-requests.
 * - `local`: a production build on http://localhost (tests, `pnpm start`): no upgrades.
 * - `development`: `next dev`, which needs `eval` for React's debugging aids.
 */
/** Request header carrying the CSP nonce from the proxy to the root layout (theme script). */
export const NONCE_HEADER = "x-nonce";

export type SecurityMode = "production" | "local" | "development";

const NONCE = /^[A-Za-z0-9+/]+={0,2}$/;

const HTTPS_ORIGIN = /^https:\/\/[a-z0-9.-]+$/;

/**
 * The origin the browser posts uploads to (ADR-011): the document bucket's, when storage is S3.
 * Local storage posts to the app itself, so there is none.
 */
export function uploadOriginOf(settings: {
  STORAGE_BACKEND: string;
  S3_BUCKET?: string | undefined;
  AWS_REGION: string;
}): string | undefined {
  if (settings.STORAGE_BACKEND !== "s3" || !settings.S3_BUCKET) return undefined;
  return `https://${settings.S3_BUCKET}.s3.${settings.AWS_REGION}.amazonaws.com`;
}

export function contentSecurityPolicy(options: {
  nonce: string;
  mode: SecurityMode;
  uploadOrigin?: string | undefined;
}): string {
  const { nonce, mode, uploadOrigin } = options;
  if (!NONCE.test(nonce)) throw new Error("CSP nonce must be base64");
  if (uploadOrigin !== undefined && !HTTPS_ORIGIN.test(uploadOrigin)) {
    throw new Error("CSP upload origin must be a plain https origin");
  }
  const directives = [
    "default-src 'self'",
    // Next.js applies the nonce to its own scripts; strict-dynamic lets them load chunks.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${mode === "development" ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    // style="" attributes can't carry a nonce (Next's error pages use them); no script risk.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    // Uploads go from the browser straight to the document bucket (presigned POST).
    `connect-src 'self'${uploadOrigin ? ` ${uploadOrigin}` : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(mode === "production" ? ["upgrade-insecure-requests"] : []),
  ];
  return directives.join("; ");
}

export function securityHeaders(options: {
  nonce: string;
  mode: SecurityMode;
  uploadOrigin?: string | undefined;
}): Record<string, string> {
  return {
    "Content-Security-Policy": contentSecurityPolicy(options),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    // Legacy twin of frame-ancestors for older browsers.
    "X-Frame-Options": "DENY",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), payment=(), browsing-topics=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    ...(options.mode === "production"
      ? { "Strict-Transport-Security": "max-age=63072000; includeSubDomains" }
      : {}),
  };
}
