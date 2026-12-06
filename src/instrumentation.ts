/**
 * Runs once when a server instance starts, before it serves requests (AC1). Node-only code lives
 * in `src/server/startup.ts`, imported only on the Node.js runtime.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { validateStartup } = await import("./server/startup");
    validateStartup();
  }
}
