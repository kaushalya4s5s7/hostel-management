import { afterEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => vi.fn());
vi.mock("./env", () => ({ env }));

const { validateStartup } = await import("./startup");

describe("validateStartup", () => {
  afterEach(() => env.mockReset());

  // AC1
  it("validates the environment", () => {
    validateStartup();
    expect(env).toHaveBeenCalledOnce();
  });

  // AC1: Next.js logs an error thrown from register() but keeps serving, so start-up exits.
  it("prints the configuration error and exits with status 1", () => {
    env.mockImplementation(() => {
      throw new Error("Invalid environment configuration:\n  DATABASE_URL: is required");
    });
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const print = vi.spyOn(console, "error").mockImplementation(() => {});
    validateStartup();
    expect(print).toHaveBeenCalledWith(expect.stringContaining("DATABASE_URL: is required"));
    expect(exit).toHaveBeenCalledWith(1);
  });
});
