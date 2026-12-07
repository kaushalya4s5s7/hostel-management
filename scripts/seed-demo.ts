/**
 * `pnpm db:seed-demo`: creates the demo organisation "Demo Hostels" and its six accounts, or puts
 * them back as seeded (idempotent; spec identity-and-access AC18, ADR-017).
 *
 * Connects as the app (DATABASE_URL, app_rw: RLS applies) and reads the app's validated
 * configuration (src/server/env.ts). Prints the organisation and the account emails; the
 * passwords are random and never printed: demo accounts are opened with the sign-in page's
 * "Try the demo as …" buttons when DEMO_MODE=true.
 */
import { db, pool } from "../src/server/db/client.ts";
import { DEMO_EMAIL_DOMAIN, DemoSeedError, seedDemo } from "../src/server/identity/demo.ts";
import { seedDemoStays } from "../src/server/allocation/demo.ts";
import { seedDemoBilling } from "../src/server/billing/demo.ts";
import { seedDemoCommunications } from "../src/server/communications/demo.ts";
import { seedDemoReports } from "../src/server/expenses/demo.ts";
import { seedDemoImports } from "../src/server/imports/demo.ts";
import { seedDemoMaintenance } from "../src/server/maintenance/demo.ts";
import { seedDemoPayments } from "../src/server/payments/demo.ts";
import { seedDemoPortal, seedDemoResidents } from "../src/server/residents/demo.ts";
import { seedDemoCheckout } from "../src/server/settlement/demo.ts";
import { logger } from "../src/server/logger.ts";

let code = 0;
try {
  const result = await seedDemo(db());
  console.log(
    `${result.organizationCreated ? "Created" : "Restored"} the demo organisation /o/${result.slug}`,
  );
  for (const account of result.accounts) {
    console.log(`  ${account.role.padEnd(12)} ${account.email}${account.created ? " (new)" : ""}`);
  }
  // The demo property, its beds and residents (spec residents): left alone when they exist.
  const resident = result.accounts.find((account) => account.role === "resident");
  if (resident) {
    const extra = await seedDemoResidents(db(), {
      orgId: result.orgId,
      residentUserId: resident.userId,
      residentEmail: resident.email,
      emailDomain: DEMO_EMAIL_DOMAIN,
    });
    console.log(
      `  property ${extra.propertyCreated ? "created" : "kept"}, ${extra.residentsCreated} residents added`,
    );
    // Holds, expected arrivals and stays on that property (spec allocation-and-check-in AC18).
    const allocation = await seedDemoStays(db(), { orgId: result.orgId });
    console.log(`  ${allocation.staysCreated} stays and holds added`);
    // feature 5 (billing): three runs through the real engine, with a credit, an adjustment, a
    // pending correction and a late fee, once.
    const billing = await seedDemoBilling(db(), { orgId: result.orgId });
    console.log(
      `  ${billing.runsCreated} billing runs and ${billing.invoicesIssued} invoices added`,
    );
    // payments-and-ledger: cash, UPI, an advance, an online payment with its settlement, a
    // reversal and a pending claim, once.
    const payments = await seedDemoPayments(db(), {
      orgId: result.orgId,
      residentUserId: resident.userId,
    });
    console.log(`  ${payments.paymentsCreated} payments added`);
  }
  // feature 8 (maintenance): tickets in every status and three tasks, once.
  const maintenance = result.accounts.find((account) => account.role === "maintenance");
  const warden = result.accounts.find((account) => account.role === "warden");
  if (resident && maintenance && warden) {
    const work = await seedDemoMaintenance(db(), {
      orgId: result.orgId,
      maintenanceUserId: maintenance.userId,
      wardenUserId: warden.userId,
      residentUserId: resident.userId,
    });
    console.log(`  ${work.ticketsCreated} tickets and ${work.tasksCreated} tasks added`);
  }
  // communications: three announcements, notifications and the delivery log, once.
  const announcements = await seedDemoCommunications(db(), {
    orgId: result.orgId,
    accounts: result.accounts,
  });
  console.log(`  ${announcements.announcementsCreated} announcements added`);
  // dashboard-and-reports: about ten expenses over the last two months, once.
  const owner = result.accounts.find((account) => account.role === "owner");
  if (owner) {
    const spending = await seedDemoReports(db(), {
      orgId: result.orgId,
      recordedByUserId: owner.userId,
    });
    console.log(`  ${spending.expensesCreated} expenses added`);
  }
  // bulk-import: a committed residents batch and a validated inventory batch, once.
  const imports = await seedDemoImports(db(), { orgId: result.orgId });
  console.log(`  ${imports.batchesCreated} import batches added`);
  // resident-portal: property office contacts and one former resident, once.
  const portal = await seedDemoPortal(db(), { orgId: result.orgId });
  console.log(`  ${portal.formerCreated} former resident added`);
  // checkout-and-settlement: an active notice, a settlement waiting for approval and a refunded
  // one, through the real services, once.
  if (resident) {
    const checkout = await seedDemoCheckout(db(), {
      orgId: result.orgId,
      accounts: result.accounts,
      residentUserId: resident.userId,
    });
    console.log(
      `  ${checkout.noticesCreated} notices and ${checkout.settlementsCreated} settlements added`,
    );
  }
  logger().info({ reason: "demo.seeded", orgId: result.orgId }, "demo organisation seeded");
} catch (error) {
  code = 1;
  console.error(
    error instanceof DemoSeedError ? error.message : `Seeding failed: ${(error as Error).name}`,
  );
  if (!(error instanceof DemoSeedError)) {
    logger().error({ reason: "demo.seed_failed", error }, "demo seed failed");
  }
} finally {
  await pool().end();
}
process.exit(code);
