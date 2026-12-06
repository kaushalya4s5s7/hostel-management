import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { parsePagination } from "./pagination";

const limits = { pageSize: 20, maxPageSize: 100 };

describe("parsePagination", () => {
  // AC13
  it("defaults to page 1 with the default page size", () => {
    expect(parsePagination({}, limits)).toEqual({ page: 1, pageSize: 20, offset: 0 });
  });

  // AC13
  it("reads page and pageSize and computes the offset", () => {
    expect(parsePagination({ page: "3", pageSize: "50" }, limits)).toEqual({
      page: 3,
      pageSize: 50,
      offset: 100,
    });
  });

  // AC13
  it("accepts URLSearchParams", () => {
    const params = new URLSearchParams("page=2&pageSize=10");
    expect(parsePagination(params, limits)).toEqual({ page: 2, pageSize: 10, offset: 10 });
  });

  // AC13
  it("clamps a page size above the maximum to the maximum", () => {
    expect(parsePagination({ pageSize: "500" }, limits).pageSize).toBe(100);
    expect(parsePagination({ pageSize: "101" }, limits).pageSize).toBe(100);
    expect(parsePagination({ pageSize: "100" }, limits).pageSize).toBe(100);
  });

  // AC13
  it.each(["0", "-1", "2.5", "abc", "1e2", "", " 3"])("rejects pageSize %j", (pageSize) => {
    expect(() => parsePagination({ pageSize }, limits)).toThrow(ZodError);
  });

  // AC13
  it.each(["0", "-2", "1.5", "x"])("rejects page %j", (page) => {
    expect(() => parsePagination({ page }, limits)).toThrow(ZodError);
  });

  // AC13: Next.js searchParams can repeat a key; an ambiguous value is rejected, not guessed.
  it("rejects a repeated parameter", () => {
    expect(() => parsePagination({ pageSize: ["10", "20"] }, limits)).toThrow(ZodError);
  });

  // AC13: an absurd page number can't produce an unsafe offset.
  it("rejects a page whose offset would be unsafe", () => {
    expect(() => parsePagination({ page: "999999999999999999" }, limits)).toThrow(ZodError);
  });
});
