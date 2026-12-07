import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import {
  addStayCharge,
  approveCorrection,
  archiveChargeTemplate,
  continueCycleRun,
  createAdjustment,
  endStayCharge,
  issueAdhocInvoice,
  previewCycleRun,
  rejectCorrection,
  setBillingSettings,
  startCycleRun,
  upsertChargeTemplate,
  voidInvoice,
} from "@/server/billing";
import type { AuthzCtx } from "@/server/identity/authorize";
import { runJobs } from "@/server/jobs";
import { newPortalResident } from "../support/allocation";
import {
  LIMITS,
  billDeps,
  billingRowCounts,
  billingSite,
  clockOn,
  codeOf,
  invoicesOf,
  placeStay,
  runCycle,
  runRow,
  type Site,
} from "../support/billing";
import { database, newStaff, pool, setSubscription } from "../support/inventory";

/**
 * The permission matrix of billing (billing-07, AC23; doc 03 §3.5): every role against every
 * billing action. Owner, admin and accountant configure, preview, run and issue ad-hoc invoices;
 * owner and accountant adjust, void, approve and reject; a warden and maintenance hold none; a
 * resident is refused; a scope miss is not found; nothing is written on a refusal. A read-only
 * organisation refuses every write, and a run in progress stops when an organisation lapses.
 */
afterAll(() => pool.end());

type Role = "owner" | "admin" | "accountant" | "warden" | "maintenance" | "resident";
const clock = clockOn("2027-01-20");
const deps = () => billDeps(clock);
const key = () => randomUUID();

interface World {
  site: Site;
  ctx: Record<Role, AuthzCtx>;
  ids: { stayId: string; residentId: string; invoiceId: string; templateId: string };
  maker: AuthzCtx;
  invoiceIds: string[];
}

async function world(): Promise<World> {
  const site = await billingSite("perm", { beds: 8 });
  const stay = await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[0]!,
    from: "2027-01-01",
  });
  await runCycle(site.org, site.org.ownerCtx, site.propertyId, "2027-01-01", clockOn("2027-01-01"));
  const invoice = (await invoicesOf(site.org, stay.residentId))[0]!;
  const templateId = (
    await upsertChargeTemplate(
      site.org.ownerCtx,
      { propertyId: site.propertyId, name: "Base", kind: "fee", monthlyPaise: 100 },
      deps(),
    )
  ).templateId;
  const ctx = {
    owner: site.org.ownerCtx,
    admin: (await newStaff(site.org, "admin", "all")).ctx,
    accountant: (await newStaff(site.org, "accountant", "all")).ctx,
    warden: (await newStaff(site.org, "warden", "all")).ctx,
    maintenance: (await newStaff(site.org, "maintenance", "all")).ctx,
    resident: (await newPortalResident(site.org, "Matrix")).ctx,
  };
  return {
    site,
    ctx,
    ids: { stayId: stay.stayId, residentId: stay.residentId, invoiceId: invoice.id, templateId },
    maker: ctx.accountant,
    invoiceIds: [],
  };
}

/** One billing action as a role calls it, each with inputs of its own so allowed calls succeed. */
type Call = (w: World, ctx: AuthzCtx) => Promise<unknown>;
const ACTIONS: Record<
  string,
  { permission: "configure" | "run" | "invoice" | "adjust"; call: Call }
> = {
  setBillingSettings: {
    permission: "configure",
    call: (w, ctx) =>
      setBillingSettings(
        ctx,
        { propertyId: w.site.propertyId, cycleStartMonth: 1 + Math.floor(Math.random() * 12) },
        deps(),
      ),
  },
  upsertChargeTemplate: {
    permission: "configure",
    call: (w, ctx) =>
      upsertChargeTemplate(
        ctx,
        { propertyId: w.site.propertyId, name: `T ${key()}`, kind: "fee", monthlyPaise: 100 },
        deps(),
      ),
  },
  archiveChargeTemplate: {
    permission: "configure",
    call: async (w, ctx) => {
      const { templateId } = await upsertChargeTemplate(
        w.site.org.ownerCtx,
        { propertyId: w.site.propertyId, name: `A ${key()}`, kind: "fee", monthlyPaise: 100 },
        deps(),
      );
      return archiveChargeTemplate(ctx, { templateId }, deps());
    },
  },
  addStayCharge: {
    permission: "configure",
    call: (w, ctx) =>
      addStayCharge(
        ctx,
        {
          stayId: w.ids.stayId,
          kind: "fee",
          description: "Fee",
          monthlyPaise: 100,
          effectiveFrom: "2027-03-01",
          idempotencyKey: key(),
        },
        deps(),
      ),
  },
  endStayCharge: {
    permission: "configure",
    call: async (w, ctx) => {
      const { stayChargeId } = await addStayCharge(
        w.site.org.ownerCtx,
        {
          stayId: w.ids.stayId,
          kind: "fee",
          description: "Ends",
          monthlyPaise: 100,
          effectiveFrom: "2027-03-01",
          idempotencyKey: key(),
        },
        deps(),
      );
      return endStayCharge(ctx, { stayChargeId, effectiveTo: "2027-06-01" }, deps());
    },
  },
  previewCycleRun: {
    permission: "run",
    call: (w, ctx) =>
      previewCycleRun(ctx, { propertyId: w.site.propertyId, periodStart: "2027-02-01" }, deps()),
  },
  startCycleRun: {
    permission: "run",
    call: (w, ctx) =>
      startCycleRun(ctx, { propertyId: w.site.propertyId, periodStart: "2026-11-01" }, deps()),
  },
  continueCycleRun: {
    permission: "run",
    call: async (w, ctx) => {
      const started = await startCycleRun(
        w.site.org.ownerCtx,
        { propertyId: w.site.propertyId, periodStart: "2026-10-01" },
        deps(),
      );
      return continueCycleRun(ctx, { runId: started.runId }, deps());
    },
  },
  issueAdhocInvoice: {
    permission: "invoice",
    call: (w, ctx) =>
      issueAdhocInvoice(
        ctx,
        {
          residentId: w.ids.residentId,
          propertyId: w.site.propertyId,
          dueDate: "2027-02-01",
          lines: [{ kind: "fee", description: "Fee", amountPaise: 100 }],
          idempotencyKey: key(),
        },
        deps(),
      ),
  },
  createAdjustment: {
    permission: "adjust",
    call: (w, ctx) =>
      createAdjustment(
        ctx,
        {
          invoiceId: w.ids.invoiceId,
          lineKind: "rent",
          amountPaise: 100,
          reason: "Matrix",
          idempotencyKey: key(),
        },
        deps(),
      ),
  },
  voidInvoice: {
    permission: "adjust",
    call: async (w, ctx) => {
      // A fresh invoice each time, so an allowed void has something to void.
      const issued = await issueAdhocInvoice(
        w.site.org.ownerCtx,
        {
          residentId: w.ids.residentId,
          propertyId: w.site.propertyId,
          dueDate: "2027-02-01",
          lines: [{ kind: "fee", description: "To void", amountPaise: 100 }],
          idempotencyKey: key(),
        },
        deps(),
      );
      return voidInvoice(ctx, { invoiceId: issued.invoiceId, reason: "Matrix" }, deps());
    },
  },
  approveCorrection: {
    permission: "adjust",
    call: async (w, ctx) => {
      const waiting = await createAdjustment(
        w.maker,
        {
          invoiceId: w.ids.invoiceId,
          lineKind: "rent",
          amountPaise: 2_600_000,
          reason: "Matrix",
          idempotencyKey: key(),
        },
        deps(),
      );
      if (waiting.status !== "pending_approval") throw new Error("expected pending");
      return approveCorrection(ctx, { correctionId: waiting.correctionId }, deps());
    },
  },
  rejectCorrection: {
    permission: "adjust",
    call: async (w, ctx) => {
      const waiting = await createAdjustment(
        w.maker,
        {
          invoiceId: w.ids.invoiceId,
          lineKind: "fee",
          amountPaise: 2_600_000,
          reason: "Matrix",
          idempotencyKey: key(),
        },
        deps(),
      );
      if (waiting.status !== "pending_approval") throw new Error("expected pending");
      return rejectCorrection(ctx, { correctionId: waiting.correctionId, reason: "No" }, deps());
    },
  },
};

const ALLOWED: Record<"configure" | "run" | "invoice" | "adjust", Role[]> = {
  configure: ["owner", "admin", "accountant"],
  run: ["owner", "admin", "accountant"],
  invoice: ["owner", "admin", "accountant"],
  adjust: ["owner", "accountant"],
};
const ROLES: Role[] = ["owner", "admin", "accountant", "warden", "maintenance", "resident"];

describe("every role against every billing action (AC23)", () => {
  // AC23
  it.each(Object.entries(ACTIONS))(
    "%s: allowed for exactly its roles, refused (FORBIDDEN or NOT_FOUND) for the rest, nothing written on a refusal",
    async (name, action) => {
      const w = await world();
      for (const role of ROLES) {
        const allowed = ALLOWED[action.permission].includes(role);
        if (allowed) {
          // The owner approving a correction the accountant asked for; the accountant approving the
          // owner's is the self-approval rule's business, not the matrix's.
          if (name === "approveCorrection" && role === "accountant") {
            w.maker = w.ctx.owner;
          } else {
            w.maker = w.ctx.accountant;
          }
          expect([name, role, await codeOf(action.call(w, w.ctx[role]))]).toEqual([
            name,
            role,
            "ok",
          ]);
        } else {
          const before = await billingRowCounts(w.site.org);
          const code = await codeOf(action.call(w, w.ctx[role]));
          expect([name, role, ["FORBIDDEN", "NOT_FOUND"].includes(code)]).toEqual([
            name,
            role,
            true,
          ]);
          // Setup rows made inside a call (a fresh template, a pending correction) are the
          // fixtures of this test, not the refused action's writes: compare after fixtures.
          if (
            ![
              "archiveChargeTemplate",
              "endStayCharge",
              "continueCycleRun",
              "voidInvoice",
              "approveCorrection",
              "rejectCorrection",
            ].includes(name)
          ) {
            expect(await billingRowCounts(w.site.org)).toEqual(before);
          }
        }
      }
    },
  );

  // AC23: the refused writes of the actions that make their own fixtures, checked by the fixture-free form.
  it("writes nothing when a warden, maintenance, a resident or an admin (for corrections) is refused", async () => {
    const w = await world();
    const waiting = await createAdjustment(
      w.ctx.accountant,
      {
        invoiceId: w.ids.invoiceId,
        lineKind: "rent",
        amountPaise: 2_600_000,
        reason: "Matrix",
        idempotencyKey: key(),
      },
      deps(),
    );
    if (waiting.status !== "pending_approval") throw new Error("expected pending");
    const charge = await addStayCharge(
      w.ctx.owner,
      {
        stayId: w.ids.stayId,
        kind: "fee",
        description: "Own",
        monthlyPaise: 100,
        effectiveFrom: "2027-03-01",
        idempotencyKey: key(),
      },
      deps(),
    );
    const run = await startCycleRun(
      w.ctx.owner,
      { propertyId: w.site.propertyId, periodStart: "2026-09-01" },
      deps(),
    );
    const before = await billingRowCounts(w.site.org);
    for (const role of ["warden", "maintenance", "resident", "admin"] as const) {
      const attempts: (() => Promise<unknown>)[] = [
        () => voidInvoice(w.ctx[role], { invoiceId: w.ids.invoiceId, reason: "No" }, deps()),
        () => approveCorrection(w.ctx[role], { correctionId: waiting.correctionId }, deps()),
        () =>
          rejectCorrection(
            w.ctx[role],
            { correctionId: waiting.correctionId, reason: "No" },
            deps(),
          ),
        () =>
          createAdjustment(
            w.ctx[role],
            {
              invoiceId: w.ids.invoiceId,
              lineKind: "rent",
              amountPaise: -1,
              reason: "No",
              idempotencyKey: key(),
            },
            deps(),
          ),
      ];
      if (role !== "admin") {
        attempts.push(
          () =>
            endStayCharge(
              w.ctx[role],
              { stayChargeId: charge.stayChargeId, effectiveTo: "2027-06-01" },
              deps(),
            ),
          () => archiveChargeTemplate(w.ctx[role], { templateId: w.ids.templateId }, deps()),
          () => continueCycleRun(w.ctx[role], { runId: run.runId }, deps()),
        );
      }
      for (const attempt of attempts) {
        expect(["FORBIDDEN", "NOT_FOUND"]).toContain(await codeOf(attempt()));
      }
    }
    expect(await billingRowCounts(w.site.org)).toEqual(before);
    // An admin may configure and run, just not correct.
    expect(
      await codeOf(
        endStayCharge(
          w.ctx.admin,
          { stayChargeId: charge.stayChargeId, effectiveTo: "2027-06-01" },
          deps(),
        ),
      ),
    ).toBe("ok");
  });

  // AC23
  it("treats a scope miss as NOT_FOUND for every action, and a role miss as FORBIDDEN first", async () => {
    const w = await world();
    const outside = (await newStaff(w.site.org, "accountant", [])).ctx;
    const waiting = await createAdjustment(
      w.ctx.owner,
      {
        invoiceId: w.ids.invoiceId,
        lineKind: "rent",
        amountPaise: 2_600_000,
        reason: "Matrix",
        idempotencyKey: key(),
      },
      deps(),
    );
    if (waiting.status !== "pending_approval") throw new Error("expected pending");
    const propertyId = w.site.propertyId;
    const attempts: Record<string, () => Promise<unknown>> = {
      setBillingSettings: () =>
        setBillingSettings(outside, { propertyId, cycleStartMonth: 2 }, deps()),
      previewCycleRun: () =>
        previewCycleRun(outside, { propertyId, periodStart: "2027-02-01" }, deps()),
      startCycleRun: () =>
        startCycleRun(outside, { propertyId, periodStart: "2027-02-01" }, deps()),
      upsertChargeTemplate: () =>
        upsertChargeTemplate(
          outside,
          { propertyId, name: "X", kind: "fee", monthlyPaise: 1 },
          deps(),
        ),
      addStayCharge: () =>
        addStayCharge(
          outside,
          {
            stayId: w.ids.stayId,
            kind: "fee",
            description: "X",
            monthlyPaise: 1,
            effectiveFrom: "2027-03-01",
            idempotencyKey: key(),
          },
          deps(),
        ),
      issueAdhocInvoice: () =>
        issueAdhocInvoice(
          outside,
          {
            residentId: w.ids.residentId,
            propertyId,
            dueDate: "2027-02-01",
            lines: [{ kind: "fee", description: "X", amountPaise: 1 }],
            idempotencyKey: key(),
          },
          deps(),
        ),
      archiveChargeTemplate: () =>
        archiveChargeTemplate(outside, { templateId: w.ids.templateId }, deps()),
      createAdjustment: () =>
        createAdjustment(
          outside,
          {
            invoiceId: w.ids.invoiceId,
            lineKind: "rent",
            amountPaise: -1,
            reason: "X",
            idempotencyKey: key(),
          },
          deps(),
        ),
      voidInvoice: () => voidInvoice(outside, { invoiceId: w.ids.invoiceId, reason: "X" }, deps()),
      approveCorrection: () =>
        approveCorrection(outside, { correctionId: waiting.correctionId }, deps()),
      rejectCorrection: () =>
        rejectCorrection(outside, { correctionId: waiting.correctionId, reason: "X" }, deps()),
    };
    for (const [name, attempt] of Object.entries(attempts)) {
      expect([name, await codeOf(attempt())]).toEqual([name, "NOT_FOUND"]);
    }
  });
});

describe("a read-only organisation (AC23)", () => {
  // AC23
  it("refuses every billing write with ORG_READ_ONLY and changes nothing", async () => {
    const w = await world();
    // Fixtures first, while writes still work.
    const charge = await addStayCharge(
      w.ctx.owner,
      {
        stayId: w.ids.stayId,
        kind: "fee",
        description: "Own",
        monthlyPaise: 100,
        effectiveFrom: "2027-03-01",
        idempotencyKey: key(),
      },
      deps(),
    );
    const run = await startCycleRun(
      w.ctx.owner,
      { propertyId: w.site.propertyId, periodStart: "2026-09-01" },
      deps(),
    );
    const waiting = await createAdjustment(
      w.ctx.accountant,
      {
        invoiceId: w.ids.invoiceId,
        lineKind: "rent",
        amountPaise: 2_600_000,
        reason: "Matrix",
        idempotencyKey: key(),
      },
      deps(),
    );
    if (waiting.status !== "pending_approval") throw new Error("expected pending");
    await setSubscription(w.site.org, { status: "read_only" });
    const lapsed = (role: "owner" | "admin" | "accountant"): AuthzCtx => ({
      ...w.ctx[role],
      subscriptionStatus: "read_only",
    });
    const calls: Record<string, () => Promise<unknown>> = {
      setBillingSettings: () =>
        setBillingSettings(
          lapsed("owner"),
          { propertyId: w.site.propertyId, cycleStartMonth: 3 },
          deps(),
        ),
      previewCycleRun: () =>
        previewCycleRun(
          lapsed("owner"),
          { propertyId: w.site.propertyId, periodStart: "2027-02-01" },
          deps(),
        ),
      startCycleRun: () =>
        startCycleRun(
          lapsed("admin"),
          { propertyId: w.site.propertyId, periodStart: "2026-08-01" },
          deps(),
        ),
      continueCycleRun: () => continueCycleRun(lapsed("owner"), { runId: run.runId }, deps()),
      upsertChargeTemplate: () =>
        upsertChargeTemplate(
          lapsed("accountant"),
          { propertyId: w.site.propertyId, name: "Late", kind: "fee", monthlyPaise: 1 },
          deps(),
        ),
      archiveChargeTemplate: () =>
        archiveChargeTemplate(lapsed("owner"), { templateId: w.ids.templateId }, deps()),
      addStayCharge: () =>
        addStayCharge(
          lapsed("owner"),
          {
            stayId: w.ids.stayId,
            kind: "fee",
            description: "Late",
            monthlyPaise: 1,
            effectiveFrom: "2027-04-01",
            idempotencyKey: key(),
          },
          deps(),
        ),
      endStayCharge: () =>
        endStayCharge(
          lapsed("owner"),
          { stayChargeId: charge.stayChargeId, effectiveTo: "2027-06-01" },
          deps(),
        ),
      issueAdhocInvoice: () =>
        issueAdhocInvoice(
          lapsed("accountant"),
          {
            residentId: w.ids.residentId,
            propertyId: w.site.propertyId,
            dueDate: "2027-02-01",
            lines: [{ kind: "fee", description: "Late", amountPaise: 1 }],
            idempotencyKey: key(),
          },
          deps(),
        ),
      createAdjustment: () =>
        createAdjustment(
          lapsed("accountant"),
          {
            invoiceId: w.ids.invoiceId,
            lineKind: "rent",
            amountPaise: -1,
            reason: "Late",
            idempotencyKey: key(),
          },
          deps(),
        ),
      voidInvoice: () =>
        voidInvoice(lapsed("owner"), { invoiceId: w.ids.invoiceId, reason: "Late" }, deps()),
      approveCorrection: () =>
        approveCorrection(lapsed("owner"), { correctionId: waiting.correctionId }, deps()),
      rejectCorrection: () =>
        rejectCorrection(
          lapsed("owner"),
          { correctionId: waiting.correctionId, reason: "Late" },
          deps(),
        ),
    };
    // Every action of the matrix is covered here (the two lists can't drift apart).
    expect(Object.keys(calls).sort()).toEqual(Object.keys(ACTIONS).sort());
    const before = await billingRowCounts(w.site.org);
    for (const [name, call] of Object.entries(calls)) {
      expect([name, await codeOf(call())]).toEqual([name, "ORG_READ_ONLY"]);
    }
    expect(await billingRowCounts(w.site.org)).toEqual(before);
  });

  // AC23
  it("stops a running cycle run failed with ORG_READ_ONLY, and a new pass finishes it after renewal", async () => {
    const w = await world();
    // A resident who arrived after January's run: the next pass has someone to bill.
    await placeStay(w.site.org, {
      propertyId: w.site.propertyId,
      bedId: w.site.bedIds[2]!,
      from: "2027-01-01",
    });
    const started = await startCycleRun(
      w.ctx.owner,
      { propertyId: w.site.propertyId, periodStart: "2027-01-01" },
      deps(),
    );
    expect(started.pass).toBe(2);
    // The organisation lapses before the runner gets to it.
    await setSubscription(w.site.org, { status: "read_only" });
    await runJobs({
      budgetMs: 10_000,
      only: [started.jobId!],
      orgId: w.site.org.orgId,
      clock,
      database,
      limits: LIMITS,
      services: { limits: LIMITS },
    });
    expect(await runRow(w.site.org, started.runId)).toMatchObject({
      status: "failed",
      last_error: "ORG_READ_ONLY",
      invoices_issued: 0,
    });
    expect((await invoicesOf(w.site.org)).filter((i) => i.kind === "cycle")).toHaveLength(1);

    // Renewed: starting again is a new pass, which bills the new resident.
    await setSubscription(w.site.org, { status: "active", currentPeriodEnd: null });
    const again = await startCycleRun(
      w.ctx.owner,
      { propertyId: w.site.propertyId, periodStart: "2027-01-01" },
      deps(),
    );
    expect(again).toMatchObject({ runId: started.runId, existing: false, pass: 3 });
    await runJobs({
      budgetMs: 10_000,
      only: [again.jobId!],
      orgId: w.site.org.orgId,
      clock,
      database,
      limits: LIMITS,
      services: { limits: LIMITS },
    });
    expect(await runRow(w.site.org, started.runId)).toMatchObject({
      status: "completed",
      pass: 3,
      last_error: null,
      invoices_issued: 1,
    });
    expect((await invoicesOf(w.site.org)).filter((i) => i.kind === "cycle")).toHaveLength(2);
  });
});
