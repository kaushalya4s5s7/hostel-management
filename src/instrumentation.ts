/**
 * Runs once when a server instance starts, before it serves requests. Validating the
 * configuration here makes a bad deploy fail at start-up instead of on the first request (AC1).
 * Next.js only logs an error thrown from `register()` and keeps serving, so a bad configuration
 * exits the process explicitly. The message names variables and rules, never values.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { env } = await import("@/server/env");
  try {
    env();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Invalid environment configuration");
    process.exit(1);
  }
}
