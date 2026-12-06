import { expect, test, type APIResponse } from "@playwright/test";

const SECURITY_HEADERS = [
  "content-security-policy",
  "x-content-type-options",
  "referrer-policy",
  "x-frame-options",
  "permissions-policy",
  "cross-origin-opener-policy",
];

function nonceOf(response: APIResponse): string | undefined {
  return /'nonce-([A-Za-z0-9+/=]+)'/.exec(response.headers()["content-security-policy"] ?? "")?.[1];
}

// AC3
test("GET /api/health returns 200 {status: ok}, uncached", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: "ok" });
  expect(response.headers()["cache-control"]).toContain("no-store");
});

// AC5, AC15: a page, a route handler and a 404 all pass through the proxy.
for (const [path, status] of [
  ["/", 200],
  ["/api/health", 200],
  ["/does-not-exist", 404],
] as const) {
  test(`${path} → ${status} with a request id and the security headers`, async ({ request }) => {
    const response = await request.get(path);
    expect(response.status()).toBe(status);
    const headers = response.headers();
    expect(headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    for (const name of SECURITY_HEADERS) expect(headers[name], name).toBeTruthy();
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(headers["x-powered-by"]).toBeUndefined();
  });
}

// AC5
test("a valid X-Request-ID is echoed; an invalid one is replaced", async ({ request }) => {
  const valid = await request.get("/api/health", { headers: { "x-request-id": "trace-42" } });
  expect(valid.headers()["x-request-id"]).toBe("trace-42");

  for (const forged of ["bad id!", "a".repeat(65), "<script>alert(1)</script>"]) {
    const response = await request.get("/api/health", { headers: { "x-request-id": forged } });
    const id = response.headers()["x-request-id"];
    expect(id).not.toBe(forged);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  }
});

// AC15
test("the CSP nonce differs per request and matches the nonce on the page's scripts", async ({
  request,
}) => {
  const first = await request.get("/");
  const second = await request.get("/");
  const nonce = nonceOf(first);
  expect(nonce).toBeTruthy();
  expect(nonce).not.toBe(nonceOf(second));

  const html = await first.text();
  const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map(([tag]) => tag);
  expect(scripts.length).toBeGreaterThan(0);
  for (const tag of scripts) expect(tag).toContain(`nonce="${nonce}"`);
});

// AC15: HSTS only in production; this server runs with APP_ENV=test.
test("no HSTS outside production", async ({ request }) => {
  const response = await request.get("/");
  expect(response.headers()["strict-transport-security"]).toBeUndefined();
  expect(response.headers()["content-security-policy"]).not.toContain("upgrade-insecure-requests");
});
