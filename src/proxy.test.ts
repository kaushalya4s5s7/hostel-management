import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const appEnv = vi.hoisted(() => ({ value: "development" as string, hops: 0 }));
vi.mock("@/server/env", () => ({
  env: () => ({ APP_ENV: appEnv.value, TRUSTED_PROXY_HOPS: appEnv.hops }),
}));

const { config, proxy } = await import("./proxy");

/** The request headers `NextResponse.next({ request: { headers } })` forwards to the app. */
function forwardedHeader(response: Response, name: string): string | null {
  return response.headers.get(`x-middleware-request-${name}`);
}

/**
 * The headers the app receives after the proxy, applied the way Next's router does
 * (`resolve-routes.js`): with `x-middleware-override-headers`, every request header not in that
 * list is deleted and each listed one takes its `x-middleware-request-<name>` value.
 */
function downstreamHeaders(sent: Record<string, string>, response: Response): Headers {
  const override = response.headers.get("x-middleware-override-headers");
  const result = new Headers(sent);
  if (override === null) return result;
  const names = new Set(
    override
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
  );
  for (const name of [...result.keys()]) if (!names.has(name)) result.delete(name);
  for (const name of names) {
    const value = response.headers.get(`x-middleware-request-${name}`);
    if (value === null) result.delete(name);
    else result.set(name, value);
  }
  return result;
}

function run(headers: Record<string, string> = {}, path = "/some/page") {
  return proxy(new NextRequest(`https://hostel.test${path}`, { headers }));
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
        // Signed in (a session cookie): a signed-out visit is redirected before forwarding.
        headers: { "x-request-path": "//evil.example", cookie: "better-auth.session_token=x.y" },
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

describe("proxy: signed-out visits to app routes", () => {
  // Ticket 03: cookie presence only, no I/O; getCtx() checks the session itself (ticket 04).
  it.each([
    ["/account/security", "/account/security"],
    ["/o/sunrise-pg", "/o/sunrise-pg"],
    ["/o/sunrise-pg/staff?tab=invites", "/o/sunrise-pg/staff?tab=invites"],
    ["/orgs", "/orgs"],
    ["/portal", "/portal"],
  ])("redirects %s to /sign-in with next", (path, next) => {
    const response = run({}, path);
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/sign-in");
    expect(location.searchParams.get("next")).toBe(next);
    // The redirect still carries the request id and security headers.
    expect(response.headers.get("x-request-id")).toBeTruthy();
    expect(response.headers.get("content-security-policy")).toBeTruthy();
  });

  it.each([["better-auth.session_token"], ["__Secure-better-auth.session_token"]])(
    "lets a request with a %s cookie through",
    (cookie) => {
      const response = run({ cookie: `${cookie}=abc.def` }, "/account/security");
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-next")).toBe("1");
    },
  );

  it.each([["/"], ["/sign-in"], ["/sign-up"], ["/api/auth/get-session"], ["/organisation"]])(
    "does not redirect public path %s",
    (path) => {
      expect(run({}, path).headers.get("location")).toBeNull();
    },
  );
});

describe("proxy: client address", () => {
  afterEach(() => {
    appEnv.hops = 0;
  });

  // AC4: the per account + IP limit keys on the address the edge saw, never a forged header.
  it("forwards the client address from x-forwarded-for and overwrites a forged header", () => {
    const sent = { "x-forwarded-for": "10.0.0.1, 203.0.113.7", "x-hm-client-ip": "198.51.100.66" };
    const response = run(sent);
    expect(forwardedHeader(response, "x-hm-client-ip")).toBe("203.0.113.7");
    expect(downstreamHeaders(sent, response).get("x-hm-client-ip")).toBe("203.0.113.7");
  });

  // AC4
  it("skips TRUSTED_PROXY_HOPS entries from the right", () => {
    appEnv.hops = 1;
    const response = run({ "x-forwarded-for": "203.0.113.7, 130.176.0.1" });
    expect(forwardedHeader(response, "x-hm-client-ip")).toBe("203.0.113.7");
  });

  // AC4: without a usable chain the forged value is removed, not passed on.
  it("removes a forged header when no address can be resolved", () => {
    const sent = { "x-hm-client-ip": "198.51.100.66", "x-forwarded-for": "not-an-ip" };
    const response = run(sent);
    expect(forwardedHeader(response, "x-hm-client-ip")).toBeNull();
    // The app's request really lacks it: the proxy overrides the request headers (the list is
    // there and carries the proxy's own headers), and the forged name is not in it.
    const override = response.headers.get("x-middleware-override-headers") ?? "";
    expect(override.split(",")).toContain("x-request-id");
    expect(override.split(",")).not.toContain("x-hm-client-ip");
    const downstream = downstreamHeaders(sent, response);
    expect(downstream.has("x-hm-client-ip")).toBe(false);
    expect(downstream.get("x-request-id")).toBe(response.headers.get("x-request-id"));
  });
});
