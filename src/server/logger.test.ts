import { Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

const headerStore = vi.hoisted(() => ({ value: new Headers() as Headers | Error }));
vi.mock("next/headers", () => ({
  headers: async () => {
    if (headerStore.value instanceof Error) throw headerStore.value;
    return headerStore.value;
  },
}));

const { createLogger, requestLogger } = await import("./logger");

function capture() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      for (const line of chunk.toString().split("\n").filter(Boolean)) {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      }
      done();
    },
  });
  return { lines, logger: createLogger({ level: "info", destination: stream }) };
}

describe("logger", () => {
  // AC6
  it("writes one JSON object per line with level, time and message", () => {
    const { lines, logger } = capture();
    logger.info({ reason: "TEST_REASON" }, "hello");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: "info", message: "hello", reason: "TEST_REASON" });
    expect(typeof lines[0]?.time).toBe("string");
    expect(new Date(lines[0]?.time as string).toISOString()).toBe(lines[0]?.time);
  });

  // AC6
  it.each(["password", "token", "secret", "authorization", "cookie", "email", "phone"])(
    "redacts %s at depth 1, 2 and 3",
    (field) => {
      const { lines, logger } = capture();
      logger.info({ [field]: "v1", a: { [field]: "v2", b: { [field]: "v3" } } }, "x");
      type Line = Record<string, string> & {
        a: Record<string, string> & { b: Record<string, string> };
      };
      const line = lines[0] as Line;
      expect(line[field]).toBe("[redacted]");
      expect(line.a[field]).toBe("[redacted]");
      expect(line.a.b[field]).toBe("[redacted]");
      expect(JSON.stringify(line)).not.toMatch(/"v[123]"/);
    },
  );

  // AC6: an error object carrying personal data (e.g. a failed query's parameters)
  it("redacts sensitive fields nested inside a logged error", () => {
    const { lines, logger } = capture();
    const error = Object.assign(new Error("boom"), { detail: { email: "a@b.in", phone: "98" } });
    logger.error({ err: error }, "failed");
    const text = JSON.stringify(lines[0]);
    expect(text).toContain("boom");
    expect(text).not.toContain("a@b.in");
    expect(text).not.toContain('"98"');
  });

  // AC6 (review of foundation-02)
  it("redacts capitalised and compound names, inside arrays and in child bindings", () => {
    const { lines, logger } = capture();
    logger
      .child({ session: { accessToken: "child-leak" } })
      .info({ Authorization: "Bearer zz", list: [{ deep: { phoneNumber: "55" } }] }, "x");
    expect(JSON.stringify(lines[0])).not.toMatch(/child-leak|Bearer zz|"55"/);
  });

  // AC6 (review): an error under `error` keeps its message and stack, like one under `err`.
  it("serialises an error logged under any key", () => {
    const { lines, logger } = capture();
    logger.error({ error: new Error("kaboom") }, "failed");
    const logged = (lines[0] as { error: { message: string; stack: string } }).error;
    expect(logged.message).toBe("kaboom");
    expect(logged.stack).toContain("kaboom");
  });

  // AC6
  it("leaves ordinary fields alone", () => {
    const { lines, logger } = capture();
    logger.info({ entity: "bed", count: 3 }, "x");
    expect(lines[0]).toMatchObject({ entity: "bed", count: 3 });
  });
});

describe("requestLogger", () => {
  // AC6
  it("binds the request id forwarded by the proxy", async () => {
    headerStore.value = new Headers({ "x-request-id": "req-abc-1" });
    const { lines, logger } = capture();
    (await requestLogger(logger)).info("inside a request");
    expect(lines[0]).toMatchObject({ requestId: "req-abc-1", message: "inside a request" });
  });

  // AC6: background work (jobs) has no request scope; logging must still work.
  it("falls back to the base logger outside a request", async () => {
    headerStore.value = new Error("headers() called outside a request scope");
    const { lines, logger } = capture();
    (await requestLogger(logger)).info("in a job");
    expect(lines[0]).toMatchObject({ message: "in a job" });
    expect(lines[0]).not.toHaveProperty("requestId");
  });
});
