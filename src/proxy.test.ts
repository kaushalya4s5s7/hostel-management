import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const appEnv = vi.hoisted(() => ({ value: "development" as string }));
vi.mock("@/server/env", () => ({ env: () => ({ APP_ENV: appEnv.value }) }));

const { config, proxy } = await import("./proxy");

/** The request headers `NextResponse.next({ request: { headers } })` forwards to the app. */
function forwardedHeader(response: Response, name: string): string | null {
  return response.headers.get(`x-middleware-request-${name}`);
}

function run(headers: Record<string, string> = {}) {
  return proxy(new NextRequest("https://hostel.test/some/page", { headers }));
}

describe("proxy: request id", () => {
  // AC5
  it("echoes a valid incoming X-Request-ID on the response and forwards it to the app", () => {
    const response = run({ "x-request-id": "client-id-42" });
    expect(response.headers.get("x-request-id")).toBe("client-id-42");
    expect(forwardedHeader(response, "x-request-id")).toBe("client-id-42");
  });

  // AC5
  it.each([["bad id!"], ["a".repeat(65)]])("replaces an invalid id (%s)", (incoming) => {
    const response = run({ "x-request-id": incoming });
    const id = response.headers.get("x-request-id");
    expect(id).not.toBe(incoming);
    expect(id).toMatch(/^[A-Za-z0-9-]{1,64}$/);
    expect(forwardedHeader(response, "x-request-id")).toBe(id);
  });

  // AC5
  it("generates an id when none is sent", () => {
    const response = run();
    expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  // AC5: pages, route handlers and 404s all pass through the proxy; static assets don't need it.
  it.each([
    ["/", true],
    ["/api/health", true],
    ["/does-not-exist", true],
    ["/_next/static/chunks/app.js", false],
    ["/_next/image", false],
    ["/favicon.ico", false],
  ])("matcher on %s → %s", (url, expected) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(expected);
  });
});

describe("proxy: requested path for getCtx's sign-in redirect (identity-and-access AC8)", () => {
  // AC8: getCtx() builds /sign-in?next=<path> from it.
  it("forwards the requested path and query, overwriting any client-sent value", () => {
    const response = proxy(
      new NextRequest("https://hostel.test/o/sunrise-pg/staff?page=2", {
        headers: { "x-request-path": "//evil.example" },
      }),
    );
    expect(forwardedHeader(response, "x-request-path")).toBe("/o/sunrise-pg/staff?page=2");
  });
});

describe("proxy: security headers", () => {
  afterEach(() => {
    appEnv.value = "development";
  });

  // AC15
  it("sets the security headers on the response", () => {
    const response = run();
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("permissions-policy")).toContain("camera=()");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  // AC15: the nonce is fresh per request and reaches Next.js through the request's CSP header.
  it("uses a different nonce for each request and forwards the CSP to the app", () => {
    const nonceOf = (response: Response) =>
      /'nonce-([A-Za-z0-9+/=]+)'/.exec(response.headers.get("content-security-policy") ?? "")?.[1];
    const first = run();
    const second = run();
    expect(nonceOf(first)).toBeTruthy();
    expect(nonceOf(first)).not.toBe(nonceOf(second));
    expect(forwardedHeader(first, "content-security-policy")).toBe(
      first.headers.get("content-security-policy"),
    );
    expect(forwardedHeader(first, "x-nonce")).toBe(nonceOf(first));
  });

  // AC15
  it("sends HSTS only when APP_ENV=production", () => {
    appEnv.value = "production";
    expect(run().headers.get("strict-transport-security")).toBe(
      "max-age=63072000; includeSubDomains",
    );
    appEnv.value = "test";
    expect(run().headers.get("strict-transport-security")).toBeNull();
  });
});
