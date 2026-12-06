import "server-only";
import { env } from "./env";

/**
 * Node.js server start-up checks, called from `src/instrumentation.ts`. Next.js only logs an
 * error thrown from `register()` and keeps serving, so a bad configuration exits the process
 * here (AC1, retro R7). The message names variables and rules, never values.
 */
export function validateStartup(): void {
  try {
    env();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Invalid environment configuration");
    process.exit(1);
  }
}
