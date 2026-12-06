import { describe, expect, it } from "vitest";
import { REDACTED, redact, sanitizeErrorMessage } from "./redact";

describe("sanitizeErrorMessage", () => {
  // AC6 (R41): drizzle appends the statement parameters to its message.
  it("drops the params part of a failed query's message, keeping the SQL", () => {
    expect(
      sanitizeErrorMessage('Failed query: select 1 where "email" = $1\nparams: a@b.in,x\ny'),
    ).toBe(`Failed query: select 1 where "email" = $1\nparams: ${REDACTED}`);
  });

  // AC6 (R41)
  it("drops the value pg quotes in an invalid-input message", () => {
    expect(sanitizeErrorMessage('invalid input syntax for type uuid: "a@b.in"')).toBe(
      `invalid input syntax for type uuid: ${REDACTED}`,
    );
  });

  // AC6 (R41): a library message quoting an address.
  it("drops e-mail addresses anywhere in a message", () => {
    expect(sanitizeErrorMessage("no user for Owner.X+1@Example.co.in (sign-in)")).toBe(
      `no user for ${REDACTED} (sign-in)`,
    );
  });

  // AC6
  it("leaves an ordinary message unchanged", () => {
    expect(sanitizeErrorMessage('duplicate key value violates unique constraint "u_key"')).toBe(
      'duplicate key value violates unique constraint "u_key"',
    );
  });
});

describe("redact of errors carrying statement values", () => {
  // AC6 (R41): value-bearing fields go, naming fields stay, also in a cause.
  it("drops params and detail at any depth of cause and sanitises message and stack", () => {
    const cause = Object.assign(new Error("duplicate key"), {
      code: "23505",
      constraint: "users_email_unique",
      detail: "Key (email)=(a@b.in) already exists.",
      hint: "h",
    });
    const error = Object.assign(
      new Error("Failed query: insert $1\nparams: a@b.in,hash-9", { cause }),
      {
        query: "insert $1",
        params: ["a@b.in", "hash-9"],
      },
    );
    const out = redact({ err: error }) as { err: Record<string, unknown> };
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/a@b\.in|hash-9/);
    expect(out.err).toMatchObject({
      query: "insert $1",
      message: `Failed query: insert $1\nparams: ${REDACTED}`,
    });
    expect(out.err.stack).toMatch(/^Error: Failed query: insert \$1/);
    expect(out.err.cause).toMatchObject({ code: "23505", constraint: "users_email_unique" });
    expect(out.err.cause).not.toHaveProperty("detail");
  });
});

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
