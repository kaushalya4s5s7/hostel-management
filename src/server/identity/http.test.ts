import { describe, expect, it } from "vitest";
import { withRetryAfter } from "./http";

describe("withRetryAfter", () => {
  // AC4: every 429 carries the standard Retry-After, including the library's per-IP limit,
  // which only sets X-Retry-After.
  it("copies X-Retry-After into Retry-After on a 429", () => {
    const response = withRetryAfter(
      new Response("{}", { status: 429, headers: { "X-Retry-After": "42" } }),
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("42");
  });

  it("keeps an existing Retry-After", () => {
    const response = withRetryAfter(
      new Response("{}", { status: 429, headers: { "Retry-After": "7", "X-Retry-After": "42" } }),
    );
    expect(response.headers.get("retry-after")).toBe("7");
  });

  it("leaves other responses alone", () => {
    const original = new Response("{}", { status: 200, headers: { "X-Retry-After": "42" } });
    expect(withRetryAfter(original)).toBe(original);
  });
});
