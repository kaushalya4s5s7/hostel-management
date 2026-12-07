import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fakeClock, type FakeClock } from "@/server/adapters/clock";
import { addDays } from "@/lib/reminders";
import { DUES_REMINDERS_JOB, handleDuesReminders } from "@/server/communications/reminders";
import { EMAIL_DISPATCH_JOB } from "@/server/communications/dispatch";
import { withTenant } from "@/server/db/tenant";
import { runJobs } from "@/server/jobs";
import { enqueue } from "@/server/jobs/queue";
import type { JobServices } from "@/server/jobs/registry";
import type { MailMessage, MailResult } from "@/server/mail";
import { database, pool, setSubscription } from "../support/inventory";
import {
  addResident,
  countRows,
  deliveriesOf,
  insertInvoice,
  jobsOf,
  remindersOf,
} from "../support/communications";
import { newSite, type Site } from "../support/maintenance";

/**
 * The daily dues reminder sweep against the real database (communications-part-2-02): AC5
 * (exactly one reminder per invoice and stage), AC6 (stopped once nothing is left to pay), AC8
 * (read-only, closed and grace organisations).
 */
afterAll(() => pool.end());

const D = "2027-02-10";
const at = (day: number, time = "04:00:00") => `${addDays(D, day)}T${time}Z`;
const day = (n: number) => addDays(D, n);

const LIMITS = {
  DUES_REMINDER_OFFSETS: [-3, 0, 3],
  DUES_REMINDER_HOUR_UTC: 4,
  DUES_REMINDER_CATCH_UP_DAYS: 2,
  DUES_REMINDER_CHUNK: 500,
  MAIL_DISPATCH_BATCH: 30,
  MAIL_MAX_PER_SECOND: 1000,
  MAIL_MAX_ATTEMPTS: 5,
  JOB_MAX_ATTEMPTS: 5,
  GRACE_DAYS: 7,
};

function recorder() {
  const sent: MailMessage[] = [];
  const deliverMail = vi.fn(async (message: MailMessage): Promise<MailResult> => {
    sent.push(message);
    return { ok: true, providerMessageId: `msg-${sent.length}` };
  });
  return { sent, deliverMail };
}

const services = (
  deliverMail?: JobServices["deliverMail"],
  limits: Partial<typeof LIMITS> = {},
): JobServices => ({
  limits: { ...LIMITS, ...limits },
  deliverMail,
  baseUrl: "http://127.0.0.1:3000",
});

/** The whole runner: makes today's daily job, runs it and the dispatch job it enqueues. */
const runner = (site: Site, clock: FakeClock, svc: JobServices) =>
  runJobs({
    budgetMs: 60_000,
    orgId: site.org.orgId,
    clock,
    database,
    limits: { JOB_BATCH_SECONDS: 40, JOB_KICK_SECONDS: 10 },
    services: svc,
  });

/** One direct call of the sweep handler on a real job row (no dispatch, no daily seam). */
async function sweep(
  site: Site,
  clock: FakeClock,
  options: { jobId?: string; limits?: Partial<typeof LIMITS>; deadline?: number } = {},
) {
  const orgId = site.org.orgId;
  const jobId =
    options.jobId ??
    (await withTenant(
      site.org,
      (tx) =>
        enqueue(tx, {
          orgId,
          type: DUES_REMINDERS_JOB,
          dedupKey: `test:${randomUUID()}`,
          maxAttempts: 5,
        }),
      database,
    ));
  const payload = await withTenant(
    site.org,
    async (tx) =>
      (
        await tx.execute<{ payload: Record<string, string> }>(
          sql`select payload from jobs where id = ${jobId}::uuid`,
        )
      ).rows[0]!.payload,
    database,
  );
  const result = await withTenant(
    site.org,
    (tx) =>
      handleDuesReminders(
        tx,
        { id: jobId, orgId, type: DUES_REMINDERS_JOB, payload, attempts: 0 },
        {
          clock,
          deadline: options.deadline ?? Date.now() + 60_000,
          services: services(undefined, options.limits),
        },
      ),
    database,
  );
  return { ...result, jobId };
}

async function newOwed(
  site: Site,
  input: {
    kind?: "cycle" | "adhoc" | "deposit";
    due: number;
    account?: boolean;
    status?: "issued" | "void";
    name?: string;
  },
) {
  const resident = await addResident(site.org, {
    account: input.account ?? true,
    preferred: site.p1,
    name: input.name,
  });
  const invoiceId = await insertInvoice(site.org, {
    propertyId: site.p1,
    residentId: resident.residentId,
    kind: input.kind ?? "cycle",
    dueDate: day(input.due),
    status: input.status,
    voidedBy: site.org.ownerId,
  });
  return { ...resident, invoiceId };
}

/** Organisation A's invoices of the spec's fixture, in property P1 (Asia/Kolkata). */
async function eleven(label: string) {
  const site = await newSite(label);
  await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
  const inv = {
    one: await newOwed(site, { kind: "cycle", due: 3 }),
    two: await newOwed(site, { kind: "adhoc", due: 0 }),
    three: await newOwed(site, { kind: "deposit", due: -3 }),
    four: await newOwed(site, { kind: "cycle", due: 4 }),
    five: await newOwed(site, { kind: "cycle", due: -1 }),
    six: await newOwed(site, { kind: "cycle", due: -10 }),
    seven: await newOwed(site, { kind: "cycle", due: 0, status: "void" }),
    nine: await newOwed(site, { kind: "cycle", due: 0 }),
    ten: await newOwed(site, { kind: "cycle", due: 0, account: false }),
  };
  const eight = await insertInvoice(site.org, {
    propertyId: site.p1,
    residentId: inv.four.residentId,
    kind: "adjustment",
    dueDate: day(0),
    totalPaise: 100,
    adjustsInvoiceId: inv.four.invoiceId,
  });
  // 9: a credit adjustment brings its amount due to 0.
  await insertInvoice(site.org, {
    propertyId: site.p1,
    residentId: inv.nine.residentId,
    kind: "adjustment",
    dueDate: day(0),
    totalPaise: -100_000,
    adjustsInvoiceId: inv.nine.invoiceId,
  });
  // 11: another organisation's invoice due on D.
  const other = await newSite(`${label}b`);
  await setSubscription(other.org, { status: "active", currentPeriodEnd: null });
  const eleventh = await newOwed(other, { kind: "cycle", due: 0 });
  return { site, other, inv, eight, eleventh };
}

const titleOf = (rows: { dedup_key: string; title: string }[], invoiceId: string, stage: number) =>
  rows.find((r) => r.dedup_key === `reminder:${invoiceId}:${stage}`)?.title;

describe("the sweep writes one reminder per invoice and stage (AC5)", () => {
  // AC5
  it("writes the in-app reminder, the delivery, one audit row and one dispatch job", async () => {
    const { site, other, inv } = await eleven("rem5a");
    const clock = fakeClock(at(0));
    const first = await sweep(site, clock);
    expect(first.done).toBe(true);

    const rows = await remindersOf(site.org.orgId);
    // 1, 2 and 3 as in the spec; 5 (due D-1) gets its "due today" because no sweep ran on D-1:
    // stage 0 is within the catch-up window (a sweep on D-1 would have made it, and the dedup
    // key then absorbs this one).
    expect(rows.map((r) => r.dedup_key).sort()).toEqual(
      [
        `reminder:${inv.one.invoiceId}:-3`,
        `reminder:${inv.two.invoiceId}:0`,
        `reminder:${inv.three.invoiceId}:3`,
        `reminder:${inv.five.invoiceId}:0`,
      ].sort(),
    );
    expect(titleOf(rows, inv.one.invoiceId, -3)).toBe("A payment is due soon");
    expect(titleOf(rows, inv.two.invoiceId, 0)).toBe("A payment is due today");
    expect(titleOf(rows, inv.three.invoiceId, 3)).toBe("A payment is overdue");
    const two = rows.find((r) => r.dedup_key === `reminder:${inv.two.invoiceId}:0`)!;
    expect(two).toMatchObject({
      user_id: inv.two.userId,
      body: null,
      link: `/portal/invoices/${inv.two.invoiceId}`,
    });

    const deliveries = await deliveriesOf(site.org.orgId);
    expect(deliveries).toHaveLength(4);
    const delivery = deliveries.find((d) => d.source_id === inv.two.invoiceId)!;
    expect(delivery).toMatchObject({
      source_type: "invoice",
      kind: "dues_reminder",
      status: "queued",
      dedup_key: `reminder:${inv.two.invoiceId}:0:${inv.two.userId}:email`,
    });
    expect(delivery.to_masked).toMatch(/^r•••@/);
    expect(delivery.to_masked).not.toContain(inv.two.userId);

    // Nothing for 4, 6, 7, 8, 9, 10 and nothing in organisation B.
    expect(await remindersOf(other.org.orgId)).toHaveLength(0);
    expect(await countRows(other.org.orgId, "email_deliveries")).toBe(0);

    const audit = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{
          actor_user_id: string | null;
          request_id: string;
          entity_id: string;
          after: unknown;
        }>(sql`select actor_user_id, request_id, entity_id, after from audit_log
                where action = 'reminders.queued'`),
      database,
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      actor_user_id: null,
      request_id: first.jobId,
      after: { date: D, notifications: 4, deliveriesQueued: 4, deliveriesSkipped: 0 },
    });
    const dispatch = await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB);
    expect(dispatch.map((j) => j.dedup_key)).toEqual([`email_dispatch:reminders:${first.jobId}`]);
    expect(dispatch[0]!.payload).toEqual({});
  });

  // AC5
  it("adds nothing when the sweep runs again, concurrently, or the next day for a sent stage", async () => {
    const { site, inv } = await eleven("rem5b");
    const clock = fakeClock(at(0));
    await Promise.all([sweep(site, clock), sweep(site, clock)]);
    expect(await remindersOf(site.org.orgId)).toHaveLength(4);
    expect(await deliveriesOf(site.org.orgId)).toHaveLength(4);
    await sweep(site, clock);
    expect(await remindersOf(site.org.orgId)).toHaveLength(4);
    expect(await countRows(site.org.orgId, "audit_log", sql`action = 'reminders.queued'`)).toBe(1);

    // The next day: invoice 2's stage 0 is still the current stage and already written; stage +3
    // is not reached. Invoice 4 (due D+4) reaches its first stage.
    await sweep(site, fakeClock(at(1)));
    const rows = await remindersOf(site.org.orgId);
    expect(rows.filter((r) => r.link?.endsWith(inv.two.invoiceId))).toHaveLength(1);
    expect(rows).toHaveLength(5);
    expect(titleOf(rows, inv.four.invoiceId, -3)).toBe("A payment is due soon");
  });

  // AC5
  it("walks chunks of 2 across runs when the deadline ends after each chunk", async () => {
    const whole = await eleven("rem5c1");
    await sweep(whole.site, fakeClock(at(0)));
    const expected = (await remindersOf(whole.site.org.orgId)).map((r) =>
      r.dedup_key.replace(/^reminder:[^:]+/, "reminder"),
    );

    const { site } = await eleven("rem5c2");
    const clock = fakeClock(at(0));
    // A deadline that has already passed: one chunk per call, the place kept in the job.
    const first = await sweep(site, clock, { limits: { DUES_REMINDER_CHUNK: 2 }, deadline: 0 });
    expect(first.done).toBe(false);
    // (Which invoices fall in the first chunk depends on their random ids.)
    expect((await remindersOf(site.org.orgId)).length).toBeLessThanOrEqual(2);
    let calls = 1;
    let state = first;
    while (!state.done && calls < 10) {
      state = await sweep(site, clock, {
        jobId: first.jobId,
        limits: { DUES_REMINDER_CHUNK: 2 },
        deadline: 0,
      });
      calls += 1;
    }
    expect(state.done).toBe(true);
    // Six candidates in chunks of two: three calls, then the walk ends on a short chunk.
    expect(calls).toBeGreaterThanOrEqual(3);
    const rows = await remindersOf(site.org.orgId);
    expect(rows.map((r) => r.dedup_key.replace(/^reminder:[^:]+/, "reminder")).sort()).toEqual(
      expected.sort(),
    );
    expect(await deliveriesOf(site.org.orgId)).toHaveLength(4);
    // Every chunk that wrote something has its own audit row; the counts add up.
    const audit = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ after: { notifications: number } }>(
          sql`select after from audit_log where action = 'reminders.queued'`,
        ),
      database,
    );
    expect(audit.rows.reduce((sum, r) => sum + r.after.notifications, 0)).toBe(4);
    // The continuation runs enqueue their own dispatch job, never an already-finished one.
    expect((await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).length).toBeGreaterThanOrEqual(1);
  });

  // AC5
  it("sends a missed 'due today' within the catch-up window and never stage 0 after stage +3", async () => {
    const { site, inv } = await eleven("rem5d");
    // The sweep did not run on D: D+1 sends invoice 2's "due today".
    await sweep(site, fakeClock(at(1)));
    let rows = await remindersOf(site.org.orgId);
    expect(titleOf(rows, inv.two.invoiceId, 0)).toBe("A payment is due today");
    expect(rows.some((r) => r.dedup_key === `reminder:${inv.two.invoiceId}:3`)).toBe(false);

    // A second organisation where nothing ran until D+3: only stage +3.
    const { site: late, inv: lateInv } = await eleven("rem5e");
    await sweep(late, fakeClock(at(3)));
    rows = await remindersOf(late.org.orgId);
    expect(titleOf(rows, lateInv.two.invoiceId, 3)).toBe("A payment is overdue");
    expect(rows.some((r) => r.dedup_key === `reminder:${lateInv.two.invoiceId}:0`)).toBe(false);
  });

  // AC5
  it("sends mail with the invoice number, due date and link, and no amount, name, phone or address", async () => {
    const site = await newSite("rem5f");
    await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
    const resident = await newOwed(site, { kind: "adhoc", due: 0, name: "Asha Verma" });
    const { rows: person } = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ email: string; phone_e164: string }>(sql`
          select u.email, r.phone_e164 from residents r join "user" u on u.id = r.user_id
           where r.id = ${resident.residentId}::uuid`),
      database,
    );
    const { sent, deliverMail } = recorder();
    await runner(site, fakeClock(at(0)), services(deliverMail));
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    const invoice = await withTenant(
      site.org,
      async (tx) =>
        (
          await tx.execute<{ number: string }>(
            sql`select number from invoices where id = ${resident.invoiceId}::uuid`,
          )
        ).rows[0]!,
      database,
    );
    expect(mail.to).toBe(person[0]!.email);
    expect(mail.kind).toBe("dues_reminder");
    expect(mail.subject).toMatch(/: A payment is due today$/);
    for (const body of [mail.text, mail.html ?? "", mail.subject]) {
      expect(body).not.toContain("Asha");
      expect(body).not.toContain("Verma");
      expect(body).not.toContain(person[0]!.phone_e164);
      expect(body).not.toContain(person[0]!.email);
      expect(body).not.toContain("Test Road");
      expect(body).not.toMatch(/₹|Rs\.?|INR|1,000|1000|100000/);
    }
    for (const body of [mail.text, mail.html ?? ""]) {
      expect(body).toContain(invoice.number);
      expect(body).toContain("10 Feb 2027");
      expect(body).toContain(`http://127.0.0.1:3000/portal/invoices/${resident.invoiceId}`);
    }
    const [delivery] = await deliveriesOf(site.org.orgId);
    expect(delivery).toMatchObject({ status: "sent", attempts: 1 });
    expect(delivery!.to_masked).not.toContain(person[0]!.email);
  });
});

describe("a reminder stops once nothing is left to pay (AC6)", () => {
  // AC6
  it("skips a queued reminder of a voided or fully credited invoice as NOT_DUE, and sends the rest", async () => {
    const site = await newSite("rem6");
    await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
    const voided = await newOwed(site, { kind: "adhoc", due: 0 });
    const credited = await newOwed(site, { kind: "cycle", due: 0 });
    const still = await newOwed(site, { kind: "deposit", due: 0 });
    const clock = fakeClock(at(0));
    await sweep(site, clock);
    expect(await deliveriesOf(site.org.orgId)).toHaveLength(3);

    await withTenant(
      site.org,
      (tx) =>
        tx.execute(sql`
          update invoices set status = 'void', voided_at = now(), voided_by = ${site.org.ownerId},
                              void_reason = 'test'
           where id = ${voided.invoiceId}::uuid`),
      database,
    );
    await insertInvoice(site.org, {
      propertyId: site.p1,
      residentId: credited.residentId,
      kind: "adjustment",
      dueDate: day(0),
      totalPaise: -100_000,
      adjustsInvoiceId: credited.invoiceId,
    });
    // A partial credit leaves something to pay: still sent.
    await insertInvoice(site.org, {
      propertyId: site.p1,
      residentId: still.residentId,
      kind: "adjustment",
      dueDate: day(0),
      totalPaise: -40_000,
      adjustsInvoiceId: still.invoiceId,
    });

    const [dispatchJob] = await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB);
    const { sent, deliverMail } = recorder();
    await runJobs({
      budgetMs: 60_000,
      orgId: site.org.orgId,
      only: [dispatchJob!.id],
      clock,
      database,
      limits: { JOB_BATCH_SECONDS: 40, JOB_KICK_SECONDS: 10 },
      services: services(deliverMail),
    });
    const rows = await deliveriesOf(site.org.orgId);
    const of = (invoiceId: string) => rows.find((r) => r.source_id === invoiceId)!;
    expect(of(voided.invoiceId)).toMatchObject({
      status: "skipped",
      error_code: "NOT_DUE",
      attempts: 0,
    });
    expect(of(credited.invoiceId)).toMatchObject({
      status: "skipped",
      error_code: "NOT_DUE",
      attempts: 0,
    });
    expect(of(still.invoiceId)).toMatchObject({ status: "sent", attempts: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain(`/portal/invoices/${still.invoiceId}`);
  });
});

describe("read-only, closed and grace organisations (AC8)", () => {
  async function invoiceTwo(label: string) {
    const site = await newSite(label);
    await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
    const two = await newOwed(site, { kind: "adhoc", due: 0 });
    return { site, two };
  }

  // AC8
  it("writes nothing in a read-only organisation on D, and stage +3 goes after renewal", async () => {
    const { site, two } = await invoiceTwo("rem8a");
    await setSubscription(site.org, { status: "read_only" });
    const { sent, deliverMail } = recorder();
    await runner(site, fakeClock(at(0)), services(deliverMail));
    expect(await remindersOf(site.org.orgId)).toHaveLength(0);
    expect(await countRows(site.org.orgId, "email_deliveries")).toBe(0);
    expect(await countRows(site.org.orgId, "audit_log", sql`action = 'reminders.queued'`)).toBe(0);
    const [job] = await jobsOf(site.org.orgId, DUES_REMINDERS_JOB);
    expect(job).toMatchObject({ status: "succeeded", dedup_key: `${DUES_REMINDERS_JOB}:${D}` });

    await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
    await runner(site, fakeClock(at(3)), services(deliverMail));
    const rows = await remindersOf(site.org.orgId);
    expect(rows.map((r) => r.dedup_key)).toEqual([`reminder:${two.invoiceId}:3`]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toMatch(/A payment is overdue$/);
  });

  // AC8
  it("writes nothing in a closed organisation", async () => {
    const { site } = await invoiceTwo("rem8b");
    await setSubscription(site.org, { status: "closed" });
    const { sent, deliverMail } = recorder();
    await runner(site, fakeClock(at(0)), services(deliverMail));
    expect(await remindersOf(site.org.orgId)).toHaveLength(0);
    expect(await countRows(site.org.orgId, "email_deliveries")).toBe(0);
    expect(sent).toHaveLength(0);
    expect((await jobsOf(site.org.orgId, DUES_REMINDERS_JOB))[0]!.status).toBe("succeeded");
  });

  // AC8
  it("sends as normal in the grace period", async () => {
    const { site, two } = await invoiceTwo("rem8c");
    await setSubscription(site.org, {
      status: "active",
      currentPeriodEnd: new Date(Date.parse(at(0)) - 2 * 86_400_000),
    });
    const { sent, deliverMail } = recorder();
    await runner(site, fakeClock(at(0)), services(deliverMail));
    expect((await remindersOf(site.org.orgId)).map((r) => r.dedup_key)).toEqual([
      `reminder:${two.invoiceId}:0`,
    ]);
    expect(sent).toHaveLength(1);
  });
});
