import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/errors";

const getCtx = vi.hoisted(() => vi.fn());
const getPortalRouteCtx = vi.hoisted(() => vi.fn());
const authorizeTicketPhotoDownload = vi.hoisted(() => vi.fn());
vi.mock("@/server/identity", () => ({ getCtx, getPortalRouteCtx }));
vi.mock("@/server/maintenance", () => ({ authorizeTicketPhotoDownload }));
// A real failure is logged by route(); the logger would read the environment.
vi.mock("@/server/logger", () => ({ requestLogger: async () => ({ error: () => {} }) }));

const { GET } = await import("./route");

const context = { params: Promise.resolve({ documentId: "11111111-1111-4111-8111-111111111111" }) };
const request = (query = "?org=sunrise") =>
  new Request(`http://localhost/api/ticket-photos/11111111-1111-4111-8111-111111111111${query}`);
const notFound = () => new AppError("NOT_FOUND", "We couldn't find that.");

/** GET /api/ticket-photos/:id (maintenance-03, AC10): who gets a 404, who gets the 302. */
describe("GET /api/ticket-photos/:id", () => {
  beforeEach(() => {
    getCtx.mockReset();
    getPortalRouteCtx.mockReset();
    authorizeTicketPhotoDownload.mockReset();
  });

  // AC10
  it("is a 404 when signed out, without an organisation, and for a non-member", async () => {
    getCtx.mockRejectedValue(new AppError("UNAUTHENTICATED", "Please sign in to continue."));
    expect((await GET(request(), context)).status).toBe(404);
    expect((await GET(request(""), context)).status).toBe(404);
    getCtx.mockRejectedValue(notFound());
    getPortalRouteCtx.mockRejectedValue(notFound());
    expect((await GET(request("?org=other"), context)).status).toBe(404);
    expect(authorizeTicketPhotoDownload).not.toHaveBeenCalled();
  });

  // AC10
  it("is the same 404 when the caller may not see the photo", async () => {
    getCtx.mockResolvedValue({ orgId: "o" });
    authorizeTicketPhotoDownload.mockRejectedValue(notFound());
    const response = await GET(request(), context);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "NOT_FOUND", message: "We couldn't find that." },
    });
  });

  // AC10
  it("uses the portal context for a resident, only for the organisation they belong to", async () => {
    getCtx.mockRejectedValue(notFound());
    getPortalRouteCtx.mockResolvedValue({ orgId: "o", orgSlug: "other-pg" });
    expect((await GET(request("?org=sunrise"), context)).status).toBe(404);
    expect(authorizeTicketPhotoDownload).not.toHaveBeenCalled();

    getPortalRouteCtx.mockResolvedValue({ orgId: "o", orgSlug: "sunrise" });
    authorizeTicketPhotoDownload.mockResolvedValue({ url: "https://bucket.example/k?sig=1" });
    expect((await GET(request("?org=sunrise"), context)).status).toBe(302);
  });

  // AC10
  it("redirects an authorised caller (302) to the presigned URL, never cached, nosniff", async () => {
    getCtx.mockResolvedValue({ orgId: "o" });
    authorizeTicketPhotoDownload.mockResolvedValue({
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

  // AC10
  it("does not hide a real failure as a 404", async () => {
    getCtx.mockResolvedValue({ orgId: "o" });
    authorizeTicketPhotoDownload.mockRejectedValue(new Error("storage down"));
    expect((await GET(request(), context)).status).toBe(500);
  });
});
