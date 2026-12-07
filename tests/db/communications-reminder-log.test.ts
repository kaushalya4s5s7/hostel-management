import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fakeClock, type FakeClock } from "@/server/adapters/clock";
import { listInvoices } from "@/server/billing";
import {
  listReminderFailures,
  reminderLog,
  retryReminderEmails,
} from "@/server/communications/reminder-log";
import { EMAIL_DISPATCH_JOB } from "@/server/communications/dispatch";
import { withTenant } from "@/server/db/tenant";
import type { AuthzCtx } from "@/server/identity/authorize";
import { runJobs } from "@/server/jobs";
import type { JobServices } from "@/server/jobs/registry";
import type { MailMessage, MailResult } from "@/server/mail";
import { codeOf, ctxOf, database, newStaff, pool, setSubscription } from "../support/inventory";
import {
  addResident,
  commsDeps,
  deliveriesOf,
  insertInvoice,
  jobsOf,
  REMINDER_LIMITS,
  sweepOnce,
} from "../support/communications";
import { newResidentAccount, newSite, type Site } from "../support/maintenance";

/**
 * The reminder delivery log (communications-part-2-03): AC9 (the invoice panel, the failures
 * list, retry) and AC10 (who may read and retry).
 */
afterAll(() => pool.end());

const D = "2027-02-10";
const day = (n: number) =>
  new Date(Date.parse(`${D}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const at = (n: number) => fakeClock(`${day(n)}T04:00:00Z`);
const deps = (clock: FakeClock, extra: Record<string, unknown> = {}) => ({
  ...commsDeps,
  clock,
  limits: { ...commsDeps.limits, DUES_REMINDER_OFFSETS: [-3, 0, 3], ...extra },
});

/** A mailer that refuses chosen recipients and records the rest. */
function mailer(refuse: (to: string) => MailResult | null = () => null) {
  const sent: MailMessage[] = [];
  const deliverMail = vi.fn(async (message: MailMessage): Promise<MailResult> => {
    const refusal = refuse(message.to);
    if (refusal) return refusal;
    sent.push(message);
    return { ok: true, providerMessageId: `msg-${sent.length}` };
  });
  const services: JobServices = {
    limits: REMINDER_LIMITS,
    deliverMail,
    baseUrl: "http://127.0.0.1:3000",
  };
  return { sent, services };
}

const dispatchAll = (site: Site, clock: FakeClock, services: JobServices) =>
  runJobs({
    budgetMs: 60_000,
    orgId: site.org.orgId,
    clock,
    database,
    limits: { JOB_BATCH_SECONDS: 40, JOB_KICK_SECONDS: 10 },
    services,
    ensureDaily: false,
  });

/**
 * An invoice due on D whose stage −3 was sent, whose stage 0 failed (`MAIL_REJECTED`) and whose
 * stage +3 is still ahead; "today" is D.
 */
async function threeStages(label: string) {
  const site = await newSite(label);
  await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
  const resident = await newResidentAccount(site.org, site.p1, "Meera Rao");
  const invoiceId = await insertInvoice(site.org, {
    propertyId: site.p1,
    residentId: resident.residentId,
    kind: "adhoc",
    dueDate: D,
  });
  const email = `${resident.userId}@maintenance.example`;
  await sweepOnce(site.org, at(-3));
  await dispatchAll(site, at(-3), mailer().services);
  await sweepOnce(site.org, at(0));
  await dispatchAll(
    site,
    at(0),
    mailer((to) => (to === email ? { ok: false, errorCode: "MAIL_REJECTED" } : null)).services,
  );
  return { site, resident, invoiceId, email };
}

describe("the reminder log of one invoice and the failures list (AC9)", () => {
  // AC9
  it("shows the three stages: sent, failed with attempts and masked address, planned", async () => {
    const { site, invoiceId, email } = await threeStages("rlog1");
    const log = await reminderLog(site.org.ownerCtx, { invoiceId }, deps(at(0)));
    expect(log.stages.map((s) => [s.offset, s.state, s.plannedDate])).toEqual([
      [-3, "sent", day(-3)],
      [0, "sent", day(0)],
      [3, "planned", day(3)],
    ]);
    expect(log.stages[0]).toMatchObject({
      title: "A payment is due soon",
      email: { status: "sent", attempts: 1, errorCode: null },
    });
    expect(log.stages[0]!.notifiedAt).toBeInstanceOf(Date);
    expect(log.stages[1]).toMatchObject({
      title: "A payment is due today",
      email: {
        status: "failed",
        errorCode: "MAIL_REJECTED",
        attempts: 1,
        gaveUp: false,
        toMasked: expect.stringMatching(/^r•••@/),
      },
    });
    expect(log.stages[2]).toMatchObject({ email: null, notifiedAt: null, reason: null });
    expect(log.retryable).toBe(1);
    expect(JSON.stringify(log)).not.toContain(email);
  });

  // AC9
  it("says why a passed stage was not sent: no portal account, void, nothing left to pay", async () => {
    const site = await newSite("rlog2");
    await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
    const noAccount = await addResident(site.org, { account: false, preferred: site.p1 });
    const withAccount = await addResident(site.org, { preferred: site.p1 });
    const open = await insertInvoice(site.org, {
      propertyId: site.p1,
      residentId: noAccount.residentId,
      kind: "adhoc",
      dueDate: D,
    });
    const voided = await insertInvoice(site.org, {
      propertyId: site.p1,
      residentId: withAccount.residentId,
      kind: "adhoc",
      dueDate: D,
      status: "void",
      voidedBy: site.org.ownerId,
    });
    const credited = await insertInvoice(site.org, {
      propertyId: site.p1,
      residentId: withAccount.residentId,
      kind: "adhoc",
      dueDate: D,
    });
    await insertInvoice(site.org, {
      propertyId: site.p1,
      residentId: withAccount.residentId,
      kind: "adjustment",
      dueDate: D,
      totalPaise: -100_000,
      adjustsInvoiceId: credited,
    });
    const reasons = async (invoiceId: string) =>
      (await reminderLog(site.org.ownerCtx, { invoiceId }, deps(at(0)))).stages.map((s) => [
        s.state,
        s.reason,
      ]);
    expect(await reasons(open)).toEqual([
      ["not_sent", "NO_PORTAL_ACCOUNT"],
      ["not_sent", "NO_PORTAL_ACCOUNT"],
      ["planned", null],
    ]);
    expect((await reasons(voided))[0]).toEqual(["not_sent", "VOID"]);
    expect((await reasons(credited))[0]).toEqual(["not_sent", "NOT_DUE"]);
  });

  // AC9
  it("lists the failure with invoice number, stage, masked address, reason and attempts, paged, with counts", async () => {
    const one = await threeStages("rlog3");
    const second = await newResidentAccount(one.site.org, one.site.p1, "Second Resident");
    const secondInvoice = await insertInvoice(one.site.org, {
      propertyId: one.site.p1,
      residentId: second.residentId,
      kind: "adhoc",
      dueDate: D,
    });
    await sweepOnce(one.site.org, at(0));
    await dispatchAll(
      one.site,
      at(0),
      mailer((to) =>
        to === `${second.userId}@maintenance.example`
          ? { ok: false, errorCode: "MAIL_UNAVAILABLE" }
          : null,
      ).services,
    );
    const page1 = await listReminderFailures(
      one.site.org.ownerCtx,
      {},
      deps(at(0), { PAGE_SIZE: 1 }),
    );
    expect(page1).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(page1.failures).toHaveLength(1);
    const page2 = await listReminderFailures(
      one.site.org.ownerCtx,
      { page: 2 },
      deps(at(0), { PAGE_SIZE: 1 }),
    );
    expect(page2.failures).toHaveLength(1);
    const all = [...page1.failures, ...page2.failures];
    expect(new Set(all.map((f) => f.id)).size).toBe(2);
    const first = all.find((f) => f.invoiceId === one.invoiceId)!;
    expect(first).toMatchObject({
      stage: 0,
      status: "failed",
      errorCode: "MAIL_REJECTED",
      attempts: 1,
      gaveUp: false,
      toMasked: expect.stringMatching(/^r•••@/),
    });
    expect(first.invoiceNumber).toMatch(/^T-/);
    expect(first.lastAttemptAt).toBeInstanceOf(Date);
    expect(all.find((f) => f.invoiceId === secondInvoice)).toMatchObject({
      errorCode: "MAIL_UNAVAILABLE",
    });
    // 30-day counts: the first invoice's two emails and the second's one (the clock is 2027).
    const counted = await listReminderFailures(one.site.org.ownerCtx, {}, deps(at(0)));
    expect(counted.counts).toMatchObject({ sent: 1, failed: 2, bounced: 0 });
    expect(JSON.stringify([page1, page2])).not.toContain(one.email);
  });

  // AC9
  it("re-queues a failed reminder email with one job and one audit row, and the next run sends it", async () => {
    const { site, invoiceId, email } = await threeStages("rlog4");
    const jobsBefore = (await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).length;
    expect(await retryReminderEmails(site.org.ownerCtx, { invoiceId }, deps(at(0)))).toEqual({
      requeued: 1,
    });
    expect(await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).toHaveLength(jobsBefore + 1);
    const audit = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ entity_id: string; after: unknown; actor_role: string }>(
          sql`select entity_id, after, actor_role from audit_log
               where action = 'reminders.emails_retried'`,
        ),
      database,
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({ entity_id: invoiceId, after: { requeued: 1 } });
    expect(JSON.stringify(audit.rows[0])).not.toContain(email);

    const healthy = mailer();
    await dispatchAll(site, at(0), healthy.services);
    expect(healthy.sent.map((m) => m.to)).toEqual([email]);
    const sent = (await deliveriesOf(site.org.orgId)).filter((d) => d.status === "sent");
    expect(sent).toHaveLength(2);
    // A call that moves nothing still writes its audit row and enqueues no job.
    const jobs = (await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).length;
    expect(await retryReminderEmails(site.org.ownerCtx, { invoiceId }, deps(at(0)))).toEqual({
      requeued: 0,
    });
    expect(await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).toHaveLength(jobs);
    const after = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ n: number }>(
          sql`select count(*)::int as n from audit_log where action = 'reminders.emails_retried'`,
        ),
      database,
    );
    expect(after.rows[0]!.n).toBe(2);
  });

  // AC9
  it("leaves a bounced row and a row at MAIL_MAX_ATTEMPTS alone", async () => {
    const { site, invoiceId } = await threeStages("rlog5");
    const [first, failed] = await deliveriesOf(site.org.orgId);
    expect(first!.status).toBe("sent");
    // The failed one has used its attempts; the sent one bounced afterwards.
    await withTenant(
      site.org,
      async (tx) => {
        await tx.execute(
          sql`update email_deliveries set attempts = 5 where id = ${failed!.id}::uuid`,
        );
        await tx.execute(sql`
          update email_deliveries set status = 'bounced', error_code = 'MAIL_BOUNCED'
           where id = ${first!.id}::uuid`);
      },
      database,
    );
    const jobs = (await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).length;
    expect(await retryReminderEmails(site.org.ownerCtx, {}, deps(at(0)))).toEqual({ requeued: 0 });
    expect(await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).toHaveLength(jobs);
    const rows = await deliveriesOf(site.org.orgId);
    expect(rows.map((r) => r.status).sort()).toEqual(["bounced", "failed"]);
    const listed = await listReminderFailures(site.org.ownerCtx, {}, deps(at(0)));
    expect(listed.total).toBe(2);
    expect(listed.failures.find((f) => f.status === "failed")).toMatchObject({ gaveUp: true });
    expect(listed.failures.find((f) => f.status === "bounced")).toMatchObject({
      errorCode: "MAIL_BOUNCED",
    });
    expect(listed.retryable).toBe(0);
    const log = await reminderLog(site.org.ownerCtx, { invoiceId }, deps(at(0)));
    expect(log.retryable).toBe(0);
    expect(log.stages[0]!.email).toMatchObject({ status: "bounced" });
  });
});

describe("who may read and retry (AC10)", () => {
  type Role = "owner" | "admin" | "accountant" | "warden" | "maintenance" | "resident";
  const allowed: Role[] = ["owner", "admin", "accountant"];

  async function world(label: string) {
    const fixture = await threeStages(label);
    const { site } = fixture;
    const ctx: Record<Role, AuthzCtx> = {
      owner: site.org.ownerCtx,
      admin: (await newStaff(site.org, "admin", "all")).ctx,
      accountant: (await newStaff(site.org, "accountant", "all")).ctx,
      warden: (await newStaff(site.org, "warden", "all")).ctx,
      maintenance: (await newStaff(site.org, "maintenance", "all")).ctx,
      resident: fixture.resident.ctx,
    };
    return { ...fixture, ctx };
  }

  // AC10
  it("lets owner, admin and accountant read and retry; everyone else is FORBIDDEN", async () => {
    const w = await world("rperm1");
    const d = deps(at(0));
    for (const role of Object.keys(w.ctx) as Role[]) {
      const ok = allowed.includes(role);
      const ctx = w.ctx[role];
      expect([role, await codeOf(reminderLog(ctx, { invoiceId: w.invoiceId }, d))]).toEqual([
        role,
        ok ? "ok" : "FORBIDDEN",
      ]);
      expect([role, await codeOf(listReminderFailures(ctx, {}, d))]).toEqual([
        role,
        ok ? "ok" : "FORBIDDEN",
      ]);
      // The retry of a role that may use it runs last, and only once has something to move.
      if (!ok) {
        expect([
          role,
          await codeOf(retryReminderEmails(ctx, { invoiceId: w.invoiceId }, d)),
        ]).toEqual([role, "FORBIDDEN"]);
      }
    }
    for (const role of allowed) {
      expect(await codeOf(retryReminderEmails(w.ctx[role], { invoiceId: w.invoiceId }, d))).toBe(
        "ok",
      );
    }
  });

  // AC10
  it("shows a scoped accountant only the invoices of their properties", async () => {
    const w = await world("rperm2");
    const { site } = w;
    const otherResident = await newResidentAccount(site.org, site.p2, "Other House");
    const otherInvoice = await insertInvoice(site.org, {
      propertyId: site.p2,
      residentId: otherResident.residentId,
      kind: "adhoc",
      dueDate: D,
    });
    await sweepOnce(site.org, at(0));
    await dispatchAll(
      site,
      at(0),
      mailer(() => ({ ok: false, errorCode: "MAIL_REJECTED" })).services,
    );
    const scoped = (await newStaff(site.org, "accountant", [site.p1])).ctx;
    const d = deps(at(0));
    expect(await codeOf(reminderLog(scoped, { invoiceId: w.invoiceId }, d))).toBe("ok");
    expect(await codeOf(reminderLog(scoped, { invoiceId: otherInvoice }, d))).toBe("NOT_FOUND");
    expect(await codeOf(retryReminderEmails(scoped, { invoiceId: otherInvoice }, d))).toBe(
      "NOT_FOUND",
    );
    const failures = await listReminderFailures(scoped, {}, d);
    expect(failures.failures.map((f) => f.invoiceId)).not.toContain(otherInvoice);
    expect(failures.failures.map((f) => f.invoiceId)).toContain(w.invoiceId);
    // "Retry all" moves only the scoped property's failed emails.
    const moved = await retryReminderEmails(scoped, {}, d);
    expect(moved.requeued).toBeGreaterThanOrEqual(1);
    const rows = await deliveriesOf(site.org.orgId, otherInvoice);
    expect(rows.every((r) => r.status === "failed")).toBe(true);
    // An unknown or malformed id is the same answer.
    expect(await codeOf(reminderLog(scoped, { invoiceId: "not-an-id" }, d))).toBe("NOT_FOUND");
  });

  // AC10
  it("reads in a read-only organisation and refuses the retry with ORG_READ_ONLY", async () => {
    const w = await world("rperm3");
    await setSubscription(w.site.org, { status: "read_only" });
    const owner = await ctxOf(w.site.org.ownerId, w.site.org.slug);
    const d = deps(at(0));
    expect(await codeOf(reminderLog(owner, { invoiceId: w.invoiceId }, d))).toBe("ok");
    expect(await codeOf(listReminderFailures(owner, {}, d))).toBe("ok");
    expect(await codeOf(retryReminderEmails(owner, { invoiceId: w.invoiceId }, d))).toBe(
      "ORG_READ_ONLY",
    );
    const rows = await deliveriesOf(w.site.org.orgId);
    expect(rows.some((r) => r.status === "queued")).toBe(false);
  });

  // AC10
  it("treats a support operator as for listInvoices: reads, no write", async () => {
    const w = await world("rperm4");
    const operator = {
      ...w.ctx.owner,
      support: { until: new Date(Date.now() + 3_600_000), grantId: "g" },
    } as AuthzCtx;
    const d = deps(at(0));
    expect(
      await codeOf(
        listInvoices(
          operator,
          {},
          { database, clock: at(0), limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
        ),
      ),
    ).toBe("ok");
    expect(await codeOf(reminderLog(operator, { invoiceId: w.invoiceId }, d))).toBe("ok");
    expect(await codeOf(listReminderFailures(operator, {}, d))).toBe("ok");
    expect(await codeOf(retryReminderEmails(operator, { invoiceId: w.invoiceId }, d))).toBe(
      "FORBIDDEN",
    );
    // A support grant on a role that has no ledger access gains nothing.
    const wardenOperator = { ...w.ctx.warden, support: operator.support } as AuthzCtx;
    expect(await codeOf(reminderLog(wardenOperator, { invoiceId: w.invoiceId }, d))).toBe(
      await codeOf(
        listInvoices(
          wardenOperator,
          {},
          { database, clock: at(0), limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
        ),
      ),
    );
  });
});
