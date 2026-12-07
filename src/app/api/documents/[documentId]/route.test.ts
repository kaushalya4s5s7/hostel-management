import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/errors";

const getCtx = vi.hoisted(() => vi.fn());
const authorizeDownload = vi.hoisted(() => vi.fn());
const getPortalRouteCtx = vi.hoisted(() => vi.fn());
vi.mock("@/server/identity", () => ({ getCtx, getPortalRouteCtx }));
vi.mock("@/server/residents", () => ({ authorizeDownload }));
// A real failure is logged by route(); the logger would read the environment.
vi.mock("@/server/logger", () => ({ requestLogger: async () => ({ error: () => {} }) }));

const { GET } = await import("./route");

const context = { params: Promise.resolve({ documentId: "11111111-1111-4111-8111-111111111111" }) };
const request = (query = "?org=sunrise") =>
  new Request(`http://localhost/api/documents/11111111-1111-4111-8111-111111111111${query}`);

/** GET /api/documents/:id (residents-03, AC5): who gets a 404, who gets the 302. */
describe("GET /api/documents/:id", () => {
  beforeEach(() => {
    getCtx.mockReset();
    authorizeDownload.mockReset();
    getPortalRouteCtx.mockReset();
    // resident-portal-03: without a staff membership the portal context is tried; by default the
    // caller is no resident either.
    getPortalRouteCtx.mockRejectedValue(new AppError("NOT_FOUND", "We couldn't find that."));
  });

  it("is a 404 when signed out", async () => {
    getCtx.mockRejectedValue(new AppError("UNAUTHENTICATED", "Please sign in to continue."));
    const response = await GET(request(), context);
    expect(response.status).toBe(404);
    expect(authorizeDownload).not.toHaveBeenCalled();
  });

  it("is a 404 without an organisation, and for a non-member of it", async () => {
    expect((await GET(request(""), context)).status).toBe(404);
    getCtx.mockRejectedValue(new AppError("NOT_FOUND", "We couldn't find that."));
    expect((await GET(request("?org=other"), context)).status).toBe(404);
  });

  it("is the same 404 when the role may not see the document", async () => {
    getCtx.mockResolvedValue({ orgId: "o" });
    authorizeDownload.mockRejectedValue(new AppError("NOT_FOUND", "We couldn't find that."));
    const response = await GET(request(), context);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "NOT_FOUND", message: "We couldn't find that." },
    });
  });

  it("redirects an authorised caller (302) to the presigned URL, never cached, nosniff", async () => {
    getCtx.mockResolvedValue({ orgId: "o" });
    authorizeDownload.mockResolvedValue({
      url: "https://bucket.s3.ap-south-1.amazonaws.com/k?sig=1",
    });
    const response = await GET(request(), context);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://bucket.s3.ap-south-1.amazonaws.com/k?sig=1",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("does not hide a real failure as a 404", async () => {
    getCtx.mockResolvedValue({ orgId: "o" });
    authorizeDownload.mockRejectedValue(new Error("storage down"));
    expect((await GET(request(), context)).status).toBe(500);
  });

  // AC8 (resident-portal-03)
  it("serves a resident through the portal context when it is the same organisation", async () => {
    getCtx.mockRejectedValue(new AppError("NOT_FOUND", "We couldn't find that."));
    getPortalRouteCtx.mockResolvedValue({ orgId: "o", orgSlug: "sunrise" });
    authorizeDownload.mockResolvedValue({ url: "https://bucket.example/k?sig=1" });
    const response = await GET(request(), context);
    expect(response.status).toBe(302);
    expect(authorizeDownload).toHaveBeenCalledWith(
      { orgId: "o", orgSlug: "sunrise" },
      "11111111-1111-4111-8111-111111111111",
    );
  });

  // AC8
  it("is a 404 for a resident of another organisation than the one asked for", async () => {
    getCtx.mockRejectedValue(new AppError("NOT_FOUND", "We couldn't find that."));
    getPortalRouteCtx.mockResolvedValue({ orgId: "o", orgSlug: "other-pg" });
    expect((await GET(request(), context)).status).toBe(404);
    expect(authorizeDownload).not.toHaveBeenCalled();
  });
});
