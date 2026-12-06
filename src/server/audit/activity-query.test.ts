import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import { actionLabel, AUDIT_ACTIONS } from "./actions";
import { parseActivityQuery } from "./activity-query";

const limits = { pageSize: 20, maxPageSize: 100 };

function failure(params: Record<string, string | string[] | undefined>): AppError {
  try {
    parseActivityQuery(params, limits);
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected a VALIDATION_FAILED error");
}

describe("parseActivityQuery", () => {
  // AC14: 20 per page by default (A5), no filters.
  it("defaults to the first page of 20 without filters", () => {
    expect(parseActivityQuery({}, limits)).toEqual({
      page: 1,
      pageSize: 20,
      offset: 0,
      actor: null,
      action: null,
    });
  });

  // AC14: the GET form sends empty values for "everyone" and "all actions".
  it("treats empty filter values as no filter", () => {
    expect(parseActivityQuery({ actor: "", action: "" }, limits)).toMatchObject({
      actor: null,
      action: null,
    });
  });

  // AC14
  it("reads the page, an actor id and an allow-listed action", () => {
    expect(
      parseActivityQuery(
        { page: "3", actor: "AbC_12-xyz", action: "organization.created" },
        limits,
      ),
    ).toEqual({
      page: 3,
      pageSize: 20,
      offset: 40,
      actor: "AbC_12-xyz",
      action: "organization.created",
    });
  });

  // AC14 (A5): the page size is bounded.
  it("clamps the page size to the maximum", () => {
    expect(parseActivityQuery({ pageSize: "500" }, limits).pageSize).toBe(100);
  });

  // AC14: anything else is VALIDATION_FAILED with the field named, never a crash.
  it.each([
    [{ page: "0" }, "page"],
    [{ page: "-1" }, "page"],
    [{ page: "abc" }, "page"],
    [{ page: ["1", "2"] }, "page"],
    [{ pageSize: "1.5" }, "pageSize"],
    [{ action: "organization.deleted" }, "action"],
    [{ action: "DROP TABLE audit_log" }, "action"],
    [{ action: ["organization.created", "mfa.enabled"] }, "action"],
    [{ actor: "x' or '1'='1" }, "actor"],
    [{ actor: "a".repeat(129) }, "actor"],
    [{ actor: ["a", "b"] }, "actor"],
  ])("%j → VALIDATION_FAILED on %s", (params, field) => {
    const error = failure(params);
    expect(error.code).toBe("VALIDATION_FAILED");
    expect(Object.keys(error.fieldErrors ?? {})).toContain(field);
  });

  // AC14: the allow-list is the catalogue of audited actions.
  it("accepts every catalogued action", () => {
    for (const action of Object.keys(AUDIT_ACTIONS)) {
      expect(parseActivityQuery({ action }, limits).action).toBe(action);
    }
  });
});

describe("actionLabel", () => {
  // AC14: actions read as text.
  it("names catalogued actions in words", () => {
    expect(actionLabel("organization.created")).toBe("Organisation created");
  });

  // AC14: an action recorded before it was catalogued still reads as text.
  it("turns an uncatalogued action into words", () => {
    expect(actionLabel("resident.checked_out")).toBe("Resident checked out");
  });
});
