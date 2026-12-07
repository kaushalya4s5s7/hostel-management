import { describe, expect, it, vi } from "vitest";
import {
  ALLOWED_PATHS,
  METRIC_NAME,
  METRIC_NAMESPACE,
  createHandler,
} from "../../infra/lambda/jobs-trigger";

/**
 * The scheduler's trigger Lambda (release-01, R1): a fake fetch and secret reader. The path
 * allow-list, the bearer, one secret read per cold start, the JSON log line with the embedded
 * backlog metric, and a failed invocation on any answer that is not 2xx.
 */
const SECRET = "trigger-test-secret-0123456789abcdef";
const ORIGIN = "https://app.example";

function setup(
  answer: () => Response = () => Response.json({ processed: 3, remaining: 2 }),
  site: { origin: string | undefined } = { origin: ORIGIN },
) {
  const { origin } = site;
  const fetchFake = vi.fn(async (...call: [RequestInfo | URL, RequestInit?]) => {
    void call;
    return answer();
  });
  const readSecret = vi.fn(async () => SECRET);
  const lines: string[] = [];
  let now = 1_800_000_000_000;
  const handler = createHandler({
    origin,
    readSecret,
    fetch: fetchFake as unknown as typeof fetch,
    log: (line) => lines.push(line),
    now: () => (now += 5),
  });
  return { handler, fetchFake, readSecret, lines };
}

describe("the jobs trigger Lambda (R1)", () => {
  it("allows exactly the two routes", () => {
    expect(ALLOWED_PATHS).toEqual(["/api/jobs/run", "/api/demo/reset"]);
  });

  it("POSTs to the jobs route with the bearer and logs the backlog as an embedded metric", async () => {
    const { handler, fetchFake, lines } = setup();
    const result = await handler({ path: "/api/jobs/run" });
    expect(result).toEqual({ path: "/api/jobs/run", status: 200, processed: 3, remaining: 2 });

    expect(fetchFake).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFake.mock.calls[0]!;
    expect(url).toBe(`${ORIGIN}/api/jobs/run`);
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    expect(init?.headers).toEqual({ authorization: `Bearer ${SECRET}` });

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(SECRET);
    const line = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(line).toMatchObject({
      path: "/api/jobs/run",
      status: 200,
      processed: 3,
      remaining: 2,
      [METRIC_NAME]: 2,
      _aws: {
        CloudWatchMetrics: [
          {
            Namespace: METRIC_NAMESPACE,
            Dimensions: [[]],
            Metrics: [{ Name: METRIC_NAME, Unit: "Count" }],
          },
        ],
      },
    });
    expect(typeof (line._aws as { Timestamp: unknown }).Timestamp).toBe("number");
    expect(typeof line.durationMs).toBe("number");
  });

  it("calls the demo reset without a backlog metric", async () => {
    const { handler, fetchFake, lines } = setup(() =>
      Response.json({ orgId: "o", slug: "demo-hostels", retiredOrgId: null }),
    );
    const result = await handler({ path: "/api/demo/reset" });
    expect(result).toEqual({
      path: "/api/demo/reset",
      status: 200,
      processed: null,
      remaining: null,
    });
    expect(fetchFake.mock.calls[0]![0]).toBe(`${ORIGIN}/api/demo/reset`);
    const line = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(line._aws).toBeUndefined();
    expect(line[METRIC_NAME]).toBeUndefined();
  });

  it("reads the secret once per cold start", async () => {
    const { handler, readSecret, fetchFake } = setup();
    await handler({ path: "/api/jobs/run" });
    await handler({ path: "/api/demo/reset" });
    await handler({ path: "/api/jobs/run" });
    expect(readSecret).toHaveBeenCalledTimes(1);
    expect(fetchFake).toHaveBeenCalledTimes(3);
  });

  it("refuses any other path before reading the secret or sending anything", async () => {
    const { handler, readSecret, fetchFake } = setup();
    for (const event of [
      { path: "/api/jobs/run/" },
      { path: "/api/auth/sign-in" },
      { path: "https://evil.example/api/jobs/run" },
      { path: "/api/jobs/run?x=1" },
      { path: 7 },
      {},
      null,
      "/api/jobs/run",
    ]) {
      await expect(handler(event)).rejects.toThrow("the path is not allowed");
    }
    expect(readSecret).not.toHaveBeenCalled();
    expect(fetchFake).not.toHaveBeenCalled();
  });

  it("refuses an origin that is not https", async () => {
    for (const origin of [undefined, "", "http://app.example", "https://app.example/x"]) {
      const { handler, fetchFake, readSecret } = setup(undefined, { origin });
      await expect(handler({ path: "/api/jobs/run" })).rejects.toThrow("TARGET_ORIGIN");
      expect(fetchFake).not.toHaveBeenCalled();
      expect(readSecret).not.toHaveBeenCalled();
    }
  });

  it("fails the invocation on an answer that is not 2xx, after logging it", async () => {
    for (const status of [401, 404, 500, 503]) {
      const { handler, lines } = setup(() => new Response("<html>nope</html>", { status }));
      await expect(handler({ path: "/api/jobs/run" })).rejects.toThrow(
        `/api/jobs/run answered ${status}`,
      );
      expect(JSON.parse(lines[0]!)).toMatchObject({ status, processed: null, remaining: null });
      expect(lines[0]).not.toContain("_aws");
    }
  });

  it("reads the secret again after a failed read, and refuses an empty one", async () => {
    const fetchFake = vi.fn(async () => Response.json({ processed: 0, remaining: 0 }));
    const readSecret = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("AccessDenied"))
      .mockResolvedValueOnce("")
      .mockResolvedValue(SECRET);
    const handler = createHandler({
      origin: ORIGIN,
      readSecret,
      fetch: fetchFake as unknown as typeof fetch,
      log: () => {},
      now: () => 0,
    });
    await expect(handler({ path: "/api/jobs/run" })).rejects.toThrow("AccessDenied");
    await expect(handler({ path: "/api/jobs/run" })).rejects.toThrow("the secret is empty");
    expect(fetchFake).not.toHaveBeenCalled();
    await expect(handler({ path: "/api/jobs/run" })).resolves.toMatchObject({ remaining: 0 });
    expect(readSecret).toHaveBeenCalledTimes(3);
  });
});
