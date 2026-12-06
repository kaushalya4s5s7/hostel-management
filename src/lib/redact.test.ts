import { describe, expect, it } from "vitest";
import { REDACTED, redact } from "./redact";

describe("redact", () => {
  // AC6
  it.each(["password", "token", "secret", "authorization", "cookie", "email", "phone"])(
    "redacts %s at depth 1, 2 and 3",
    (field) => {
      const out = redact({ [field]: "v1", a: { [field]: "v2", b: { [field]: "v3" } } });
      expect(JSON.stringify(out)).not.toMatch(/v[123]/);
      expect(out).toEqual({
        [field]: REDACTED,
        a: { [field]: REDACTED, b: { [field]: REDACTED } },
      });
    },
  );

  // AC6 (review of foundation-02): header objects use capitalised names.
  it("matches field names regardless of case", () => {
    const out = redact({
      Authorization: "Bearer x",
      req: { headers: { Cookie: "s=1", PHONE: "9" } },
    });
    expect(JSON.stringify(out)).not.toMatch(/Bearer|s=1|"9"/);
  });

  // AC6 (review): compound names carry the same data.
  it.each([
    "accessToken",
    "refresh_token",
    "passwordHash",
    "set-cookie",
    "clientSecret",
    "contactEmail",
    "phoneNumber",
  ])("redacts the compound name %s", (field) => {
    expect(redact({ [field]: "leak-me" })).toEqual({ [field]: REDACTED });
  });

  // AC6 (review): an array is a container, not a level.
  it("looks through arrays without counting them as a level", () => {
    const out = redact({ a: [{ b: { phone: "98" } }], users: [{ email: "x@y.in" }] });
    expect(JSON.stringify(out)).not.toMatch(/98|x@y\.in/);
  });

  // AC6: deeper than the minimum the spec asks for, and bounded.
  it("redacts beyond depth 3 and stops at a bounded depth", () => {
    const deep = { l1: { l2: { l3: { l4: { l5: { token: "t" } } } } } };
    expect(JSON.stringify(redact(deep))).not.toContain('"t"');
    let nested: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 20; i++) nested = { n: nested };
    expect(JSON.stringify(redact(nested))).toContain("[truncated]");
  });

  // AC6
  it("turns errors into plain objects with message and stack, redacting their properties", () => {
    const cause = Object.assign(new Error("inner"), { email: "c@d.in" });
    const error = Object.assign(new Error("outer", { cause }), { detail: { phone: "77" } });
    const out = redact({ error }) as { error: Record<string, unknown> };
    expect(out.error).toMatchObject({ type: "Error", message: "outer" });
    expect(typeof out.error.stack).toBe("string");
    expect(JSON.stringify(out)).toContain("inner");
    expect(JSON.stringify(out)).not.toMatch(/c@d\.in|"77"/);
  });

  // AC6
  it("survives cycles and leaves other values unchanged", () => {
    const a: Record<string, unknown> = { name: "bed", count: 3, ok: true, none: null };
    a.self = a;
    const out = redact(a) as Record<string, unknown>;
    expect(out).toMatchObject({ name: "bed", count: 3, ok: true, none: null, self: "[circular]" });
    expect(redact("plain")).toBe("plain");
    expect(redact([1, "x"])).toEqual([1, "x"]);
  });

  // AC6: the input is never mutated.
  it("does not mutate its input", () => {
    const input = { password: "p", nested: { token: "t" } };
    redact(input);
    expect(input).toEqual({ password: "p", nested: { token: "t" } });
  });
});
