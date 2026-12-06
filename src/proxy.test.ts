import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, proxy } from "./proxy";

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
