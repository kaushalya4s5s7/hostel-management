/**
 * `pnpm platform:grant <email> <platform_admin|support_operator>`: gives an existing, verified
 * account a platform role (ADR-021, spec identity-and-access AC19). Idempotent. Exits 1 with a
 * message for an unknown or unverified email, a demo account or an unknown role; 2 for wrong
 * usage.
 *
 * Connects as the app (DATABASE_URL, app_rw) with the app's validated configuration.
 */
import { PLATFORM_ROLES } from "../src/lib/roles.ts";
import { db, pool } from "../src/server/db/client.ts";
import { env } from "../src/server/env.ts";
import { grantPlatformRole, PlatformGrantError } from "../src/server/identity/platform-grant.ts";
import { logger } from "../src/server/logger.ts";

const [email, role, ...rest] = process.argv.slice(2);
if (!email || !role || rest.length > 0) {
  console.error(`Usage: pnpm platform:grant <email> <${PLATFORM_ROLES.join("|")}>`);
  process.exit(2);
}

let code = 0;
try {
  const result = await grantPlatformRole(db(), email, role, env().PRIVILEGED_SESSION_HOURS);
  console.log(
    result.granted
      ? `Granted ${result.role}. They must set up two-step sign-in at their next visit.`
      : `That account already holds ${result.role}; nothing changed.`,
  );
  if (result.granted) {
    logger().info(
      { reason: "platform.role_granted", userId: result.userId, role: result.role },
      "platform role granted",
    );
  }
} catch (error) {
  code = 1;
  if (error instanceof PlatformGrantError) {
    console.error(error.message);
  } else {
    console.error(`The grant failed: ${(error as Error).name}`);
    logger().error({ reason: "platform.grant_failed", error }, "platform grant failed");
  }
} finally {
  await pool().end();
}
process.exit(code);
