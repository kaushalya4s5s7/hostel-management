import { describe, expect, it } from "vitest";
import { CSV_BOM, csvRow, formatCell, quoteField } from "./csv";

describe("csv cells (AC2)", () => {
  // AC2
  it("formats null, booleans, numbers, dates and JSON", () => {
    expect(formatCell(null)).toBe("");
    expect(formatCell(undefined)).toBe("");
    expect(formatCell(true)).toBe("true");
    expect(formatCell(false)).toBe("false");
    expect(formatCell(12_500_000)).toBe("12500000");
    expect(formatCell(12n)).toBe("12");
    expect(formatCell(new Date("2026-12-07T10:00:00.123Z"))).toBe("2026-12-07T10:00:00.123Z");
    expect(formatCell({ a: 1 })).toBe('{"a":1}');
    expect(formatCell(["x", "y"])).toBe('["x","y"]');
  });

  // AC2
  it.each(["=HYPERLINK(1)", "+1", "-1x", "@SUM(A1)", "\tx", "\rx", "-1+2"])(
    "prefixes a formula lead %j with an apostrophe",
    (text) => {
      expect(formatCell(text)).toBe(`'${text}`);
    },
  );

  it("keeps a negative amount as a number", () => {
    expect(formatCell(-500)).toBe("-500");
    expect(formatCell("-500")).toBe("-500");
  });

  it("leaves ordinary text and a number inside text alone", () => {
    expect(formatCell("Asha Rao")).toBe("Asha Rao");
    expect(formatCell("a=b")).toBe("a=b");
  });

  // AC2
  it("quotes per RFC 4180", () => {
    expect(quoteField("plain")).toBe("plain");
    expect(quoteField("a,b")).toBe('"a,b"');
    expect(quoteField('say "hi"')).toBe('"say ""hi"""');
    expect(quoteField("two\nlines")).toBe('"two\nlines"');
  });

  it("writes a row with CRLF and keeps non-ASCII text", () => {
    expect(csvRow(["Zoë", "=1+1", 3, null])).toBe("Zoë,'=1+1,3,\r\n");
    expect(CSV_BOM).toBe("﻿");
  });
});
