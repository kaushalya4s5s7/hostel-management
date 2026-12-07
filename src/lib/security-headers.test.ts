import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, securityHeaders, uploadOriginOf } from "./security-headers";

const directives = (csp: string) =>
  Object.fromEntries(
    csp.split(";").map((part) => {
      const [name = "", ...values] = part.trim().split(/\s+/);
      return [name, values.join(" ")];
    }),
  );

describe("contentSecurityPolicy", () => {
  // AC15
  it("allows scripts only with the request's nonce (strict-dynamic), no unsafe-inline", () => {
    const csp = directives(contentSecurityPolicy({ nonce: "abc123", mode: "production" }));
    expect(csp["script-src"]).toBe("'self' 'nonce-abc123' 'strict-dynamic'");
    expect(csp["style-src"]).toBe("'self' 'nonce-abc123'");
    expect(csp["default-src"]).toBe("'self'");
    expect(csp["object-src"]).toBe("'none'");
    expect(csp["base-uri"]).toBe("'self'");
    expect(csp["form-action"]).toBe("'self'");
    expect(csp["frame-ancestors"]).toBe("'none'");
    expect(csp).toHaveProperty("upgrade-insecure-requests");
    expect(JSON.stringify(csp["script-src"])).not.toContain("unsafe");
  });

  // AC15: React needs eval in development only; local http must not be upgraded to https.
  it("relaxes only what development needs", () => {
    const dev = directives(contentSecurityPolicy({ nonce: "n", mode: "development" }));
    expect(dev["script-src"]).toContain("'unsafe-eval'");
    expect(dev).not.toHaveProperty("upgrade-insecure-requests");
    const local = directives(contentSecurityPolicy({ nonce: "n", mode: "local" }));
    expect(local["script-src"]).not.toContain("unsafe-eval");
    expect(local).not.toHaveProperty("upgrade-insecure-requests");
  });

  // AC15: a nonce must be a plain base64 token, never something that could break the header.
  it("rejects a nonce that is not base64", () => {
    expect(() =>
      contentSecurityPolicy({ nonce: "x'; script-src *", mode: "production" }),
    ).toThrow();
  });
});

describe("securityHeaders", () => {
  // AC15
  it("sets the standard headers", () => {
    const headers = securityHeaders({ nonce: "abc", mode: "local" });
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["Permissions-Policy"]).toMatch(/camera=\(\).*microphone=\(\).*geolocation=\(\)/);
    expect(headers["Content-Security-Policy"]).toContain("'nonce-abc'");
  });

  // AC15
  it("adds HSTS only in production", () => {
    expect(securityHeaders({ nonce: "a", mode: "production" })["Strict-Transport-Security"]).toBe(
      "max-age=63072000; includeSubDomains",
    );
    expect(securityHeaders({ nonce: "a", mode: "local" })).not.toHaveProperty(
      "Strict-Transport-Security",
    );
    expect(securityHeaders({ nonce: "a", mode: "development" })).not.toHaveProperty(
      "Strict-Transport-Security",
    );
  });
});

// Retro R81: the browser posts a file straight to the S3 bucket (presigned POST, ADR-011), so
// the policy must allow that one origin; with `connect-src 'self'` every upload failed live.
describe("uploads to the document bucket", () => {
  const bucket = "https://hostel-docs.s3.ap-south-1.amazonaws.com";

  it("allows connections to the bucket's origin, and only that, when one is given", () => {
    const csp = directives(
      contentSecurityPolicy({ nonce: "abc", mode: "production", uploadOrigin: bucket }),
    );
    expect(csp["connect-src"]).toBe(`'self' ${bucket}`);
    expect(csp["form-action"]).toBe("'self'");
    expect(csp["default-src"]).toBe("'self'");
    expect(csp["img-src"]).toBe("'self' blob: data:");
  });

  it("stays 'self' without a bucket (local storage posts to the app itself)", () => {
    expect(directives(contentSecurityPolicy({ nonce: "abc", mode: "local" }))["connect-src"]).toBe(
      "'self'",
    );
  });

  it("refuses anything that is not a plain https origin", () => {
    for (const origin of [
      "http://hostel-docs.s3.ap-south-1.amazonaws.com",
      "https://hostel-docs.s3.ap-south-1.amazonaws.com/path",
      "https://a.example; script-src *",
      "*",
    ]) {
      expect(() =>
        contentSecurityPolicy({ nonce: "abc", mode: "production", uploadOrigin: origin }),
      ).toThrow(/upload origin/);
    }
  });

  it("derives the origin from the storage settings, only for S3", () => {
    expect(
      uploadOriginOf({ STORAGE_BACKEND: "s3", S3_BUCKET: "hostel-docs", AWS_REGION: "ap-south-1" }),
    ).toBe(bucket);
    expect(
      uploadOriginOf({
        STORAGE_BACKEND: "local",
        S3_BUCKET: "hostel-docs",
        AWS_REGION: "ap-south-1",
      }),
    ).toBeUndefined();
    expect(
      uploadOriginOf({ STORAGE_BACKEND: "s3", S3_BUCKET: undefined, AWS_REGION: "ap-south-1" }),
    ).toBeUndefined();
  });
});
