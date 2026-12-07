import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/errors";

const getCtx = vi.hoisted(() => vi.fn());
const getPortalRouteCtx = vi.hoisted(() => vi.fn());
const invoicePdfUrl = vi.hoisted(() => vi.fn());
vi.mock("@/server/identity", () => ({ getCtx, getPortalRouteCtx }));
vi.mock("@/server/billing", () => ({ invoicePdfUrl }));
// A real failure is logged by route(); the logger would read the environment.
vi.mock("@/server/logger", () => ({ requestLogger: async () => ({ error: () => {} }) }));

const { GET } = await import("./route");

const ID = "11111111-1111-4111-8111-111111111111";
const context = { params: Promise.resolve({ invoiceId: ID }) };
const request = (query = "?org=sunrise") =>
  new Request(`http://localhost/api/invoices/${ID}/pdf${query}`);
const notFound = () => new AppError("NOT_FOUND", "We couldn't find that.");

/** GET /api/invoices/:id/pdf (billing-06, AC20): who gets the 404, who gets the 302. */
describe("GET /api/invoices/:id/pdf", () => {
  beforeEach(() => {
    getCtx.mockReset();
    getPortalRouteCtx.mockReset();
    invoicePdfUrl.mockReset();
  });

  // AC20
  it("is a 404 when signed out, without an organisation, and for a non-member", async () => {
    getCtx.mockRejectedValue(new AppError("UNAUTHENTICATED", "Please sign in to continue."));
    expect((await GET(request(), context)).status).toBe(404);
    expect((await GET(request(""), context)).status).toBe(404);
    getCtx.mockRejectedValue(notFound());
    getPortalRouteCtx.mockRejectedValue(notFound());
    expect((await GET(request("?org=other"), context)).status).toBe(404);
    expect(invoicePdfUrl).not.toHaveBeenCalled();
  });

  // AC20
  it("answers every refusal with the same 404 body", async () => {
    getCtx.mockResolvedValue({ orgId: "o" });
    const bodies: unknown[] = [];
    for (const code of ["NOT_FOUND", "FORBIDDEN", "UNAUTHENTICATED"] as const) {
      invoicePdfUrl.mockRejectedValue(new AppError(code, "x"));
      const response = await GET(request(), context);
      expect(response.status).toBe(404);
      bodies.push(await response.json());
    }
    expect(bodies).toEqual(
      Array(3).fill({ error: { code: "NOT_FOUND", message: "We couldn't find that." } }),
    );
  });

  // AC20
  it("uses the portal context for a resident, only for the organisation they belong to", async () => {
    getCtx.mockRejectedValue(notFound());
    getPortalRouteCtx.mockResolvedValue({ orgId: "o", orgSlug: "other-pg" });
    expect((await GET(request("?org=sunrise"), context)).status).toBe(404);
    expect(invoicePdfUrl).not.toHaveBeenCalled();
    getPortalRouteCtx.mockResolvedValue({ orgId: "o", orgSlug: "sunrise" });
    invoicePdfUrl.mockResolvedValue({
      url: "https://bucket.example/k?sig=1",
      fileName: "INV-000001.pdf",
    });
    expect((await GET(request("?org=sunrise"), context)).status).toBe(302);
  });

  // AC20
  it("redirects an authorised caller (302) to the presigned URL, never cached, nosniff", async () => {
    getCtx.mockResolvedValue({ orgId: "o" });
    invoicePdfUrl.mockResolvedValue({
      url: "https://bucket.s3.ap-south-1.amazonaws.com/k?sig=1",
      fileName: "INV-000001.pdf",
    });
    const response = await GET(request(), context);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://bucket.s3.ap-south-1.amazonaws.com/k?sig=1",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(invoicePdfUrl).toHaveBeenCalledWith({ orgId: "o" }, { invoiceId: ID });
  });

  // AC20
  it("answers 503 INTERNAL when the PDF could not be stored, and does not hide other failures", async () => {
    getCtx.mockResolvedValue({ orgId: "o" });
    invoicePdfUrl.mockRejectedValue(new AppError("INTERNAL", "The invoice couldn't be prepared."));
    const response = await GET(request(), context);
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("INTERNAL");
    invoicePdfUrl.mockRejectedValue(new Error("storage down"));
    expect((await GET(request(), context)).status).toBe(500);
  });
});
