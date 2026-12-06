import { afterEach, describe, expect, it, vi } from "vitest";

const validateStartup = vi.hoisted(() => vi.fn());
vi.mock("./server/startup", () => ({ validateStartup }));

const { register } = await import("./instrumentation");

describe("instrumentation register()", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    validateStartup.mockReset();
  });

  // AC1: configuration is validated when the Node.js server starts.
  it("runs the start-up checks on the Node.js runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    await register();
    expect(validateStartup).toHaveBeenCalledOnce();
  });

  // AC1: other runtimes (none used; ADR-019) skip the Node-only checks.
  it("does nothing on another runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await register();
    expect(validateStartup).not.toHaveBeenCalled();
  });
});
