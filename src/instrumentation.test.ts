import { afterEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => vi.fn());
vi.mock("@/server/env", () => ({ env }));

const { register } = await import("./instrumentation");

describe("instrumentation register()", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    env.mockReset();
  });

  // AC1: configuration is validated when the server starts, not on the first request.
  it("validates the environment at Node.js server start-up", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    await register();
    expect(env).toHaveBeenCalledOnce();
  });

  // AC1: Next.js logs an error thrown from register() but keeps serving, so register() stops
  // the process itself, printing only the variable names and rules.
  it("prints the configuration error and exits with status 1", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    env.mockImplementation(() => {
      throw new Error("Invalid environment configuration:\n  DATABASE_URL: is required");
    });
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const print = vi.spyOn(console, "error").mockImplementation(() => {});
    await register();
    expect(print).toHaveBeenCalledWith(expect.stringContaining("DATABASE_URL: is required"));
    expect(exit).toHaveBeenCalledWith(1);
  });
});
