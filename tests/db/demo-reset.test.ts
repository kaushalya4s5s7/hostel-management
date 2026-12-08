import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { issueAdhocInvoice } from "@/server/billing";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import type { DemoSite } from "@/server/identity/demo";
import { adminDatabaseUrl, appDatabaseUrl } from "../support/database";
import { LIMITS } from "../support/billing";
import { ctxOf, database, pool } from "../support/inventory";

/**
 * The nightly demo reset (release-01, AC7; ADR-017), against the real database as app_rw, on a
 * demo site of its own: the route rotates the demo organisation (the old one retired, a fresh
 * one seeded under the demo slug), a visitor's changes are gone, a second call the same day and
 * a concurrent call do nothing, the refusals touch nothing, and a retired demo organisation
 * past its keep days is purged while the live one never is.
 */
vi.mock("next/server", () => ({ connection: async () => {} }));

// The route resets the real demo site with the system clock; here it gets this file's site,
// clock, storage and connections, and everything else of the module is the real thing.
const injected = vi.hoisted(() => ({ deps: {} as Record<string, unknown> }));
vi.mock("@/server/demo", async (original) => {
  const real = await original<typeof import("@/server/demo")>();
  return {
    ...real,
    resetDemo: (deps: Parameters<typeof real.resetDemo>[0]) =>
      real.resetDemo({ ...deps, ...injected.deps }),
  };
});

const SECRET = "demo-reset-test-job-runner-secret-0123456789abcdef";
const KEEP_DAYS = 7;
const DAY = 86_400_000;
const run = randomUUID().slice(0, 8);
const site: DemoSite = {
  name: `Demo Reset ${run}`,
  slug: `demo-rst-${run}`,
  emailDomain: `${run}.demo-rst.example`,
};
const storage = createLocalStorage({
  dir: join(tmpdir(), `hostel-demo-reset-${run}`),
  secret: "test-only-secret-0123456789abcdef-demo-reset",
});
// The organisation's created_at is the database's now(): the resets happen on later days.
const start = Date.now();
const clock = fakeClock(new Date(start + DAY));
const deps = { database, connections: pool, clock, storage, site, keepDays: KEEP_DAYS };

let admin: Client;
let demo: typeof import("@/server/demo");
let route: typeof import("@/app/api/demo/reset/route");

function stubEnv(overrides: Record<string, string> = {}) {
  vi.stubEnv("DATABASE_URL", appDatabaseUrl());
  vi.stubEnv("APP_ENV", "test");
  vi.stubEnv("DEMO_MODE", "true");
  vi.stubEnv("JOB_RUNNER_SECRET", SECRET);
  for (const [key, value] of Object.entries(overrides)) vi.stubEnv(key, value);
}

beforeAll(async () => {
  stubEnv();
  injected.deps = deps;
  demo = await vi.importActual<typeof import("@/server/demo")>("@/server/demo");
  route = await import("@/app/api/demo/reset/route");
  admin = new Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await admin.end();
  await pool.end();
});

const call = (
  handler: (request: Request, ctx: unknown) => Promise<Response> | Response,
  auth?: string,
  method = "POST",
) =>
  handler(
    new Request("http://localhost/api/demo/reset", {
      method,
      headers: auth === undefined ? {} : { authorization: auth },
    }),
    undefined,
  );

const one = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
  (await admin.query<T>(text, values)).rows[0]!;
const count = async (text: string, values: unknown[] = []) =>
  Number((await one<{ n: string }>(`select count(*) as n from ${text}`, values)).n);

/**
 * How much of every feature's demo data an organisation holds. Invoices and payments are not
 * counted exactly: the payments seed picks its two residents by id, so the number of
 * adjustments and of settlement payments differs by one or two from one seed to the next.
 */
const COUNTED = [
  "properties",
  "beds",
  "residents",
  "stays",
  "cycle_runs",
  "tickets",
  "tasks",
  "announcements",
  "expenses",
  "import_batches",
  "notices",
  "settlements",
  "refunds",
] as const;
async function seededCounts(orgId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of COUNTED) counts[table] = await count(`${table} where org_id = $1`, [orgId]);
  for (const table of ["invoices", "payments"]) {
    counts[`has_${table}`] = Math.min(1, await count(`${table} where org_id = $1`, [orgId]));
  }
  counts.active_memberships = await count("memberships where org_id = $1 and status = 'active'", [
    orgId,
  ]);
  return counts;
}

const liveOrg = () =>
  one<{ id: string }>("select id from organizations where slug = $1", [site.slug]);
const day = (instant: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" })
    .format(instant)
    .replaceAll("-", "");
const retiredSlug = (instant: Date) => `${site.slug}-retired-${day(instant)}`;
const demoSessions = () =>
  count(`session s join "user" u on u.id = s.user_id where u.email like $1`, [
    `%@${site.emailDomain}`,
  ]);
const demoMail = () => count("captured_mail where recipient like $1", [`%@${site.emailDomain}`]);

const LONG = 240_000;
let first: { orgId: string; counts: Record<string, number> };
let second: string;

describe("the nightly demo reset (AC7)", () => {
  // AC7
  it(
    "does nothing to a demo organisation seeded today",
    async () => {
      const seeded = await demo.seedDemoAll(database, site, { clock, storage });
      first = { orgId: seeded.orgId, counts: await seededCounts(seeded.orgId) };
      expect(first.counts.residents).toBeGreaterThan(0);
      expect(first.counts.has_invoices).toBe(1);
      expect(first.counts.has_payments).toBe(1);
      expect(first.counts.active_memberships).toBe(6);

      const result = await demo.resetDemo({ ...deps, clock: fakeClock(new Date(start)) });
      expect(result).toEqual({
        orgId: first.orgId,
        slug: site.slug,
        retiredOrgId: null,
        purgedOrgIds: [],
      });
      expect((await liveOrg()).id).toBe(first.orgId);
    },
    LONG,
  );

  // AC7
  it(
    "POST with the bearer retires the demo organisation and seeds a fresh one without the visitor's changes",
    async () => {
      // A visitor's evening: a revoked member, a new resident, an extra invoice, a session
      // and some mail.
      const owner = await one<{ user_id: string }>(
        "select user_id from memberships where org_id = $1 and role = 'owner'",
        [first.orgId],
      );
      const warden = await one<{ id: string; user_id: string }>(
        "select id, user_id from memberships where org_id = $1 and role = 'warden'",
        [first.orgId],
      );
      await withTenant(
        { orgId: first.orgId },
        async (tx) => {
          await tx.execute(
            sql`update memberships set status = 'revoked', revoked_at = now() where id = ${warden.id}`,
          );
          await tx.execute(
            sql`insert into residents (org_id, full_name, name_normalized, phone_e164)
                values (${first.orgId}, 'Visitor Made', 'visitor made', '+919000012345')`,
          );
        },
        database,
      );
      const stay = await one<{ resident_id: string; property_id: string }>(
        `select resident_id, property_id from stays
          where org_id = $1 and kind = 'stay' and status = 'active' and checked_in_at is not null
          limit 1`,
        [first.orgId],
      );
      const ownerCtx = await ctxOf(owner.user_id, site.slug);
      await issueAdhocInvoice(
        ownerCtx,
        {
          residentId: stay.resident_id,
          propertyId: stay.property_id,
          dueDate: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
            new Date(start + 5 * DAY),
          ),
          lines: [{ kind: "fee", description: "Visitor's fee", amountPaise: 12_300 }],
          idempotencyKey: randomUUID(),
        },
        { database, clock: fakeClock(new Date(start)), limits: LIMITS },
      );
      await admin.query(
        `insert into session (id, expires_at, token, user_id)
         values ($1, now() + interval '1 day', $2, $3)`,
        [`demo-reset-${run}`, `token-${run}`, owner.user_id],
      );
      await admin.query(
        `insert into captured_mail (recipient, subject, kind, text_body)
         values ($1, 'Visitor mail', 'test', 'hello')`,
        [`owner@${site.emailDomain}`],
      );
      expect(await seededCounts(first.orgId)).not.toEqual(first.counts);
      expect(
        await count("invoice_lines where org_id = $1 and description = $2", [
          first.orgId,
          "Visitor's fee",
        ]),
      ).toBe(1);
      expect(await demoSessions()).toBe(1);
      expect(await demoMail()).toBeGreaterThan(0);

      const response = await call(route.POST, `Bearer ${SECRET}`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      second = (await liveOrg()).id;
      expect(second).not.toBe(first.orgId);
      expect(body).toEqual({ orgId: second, slug: site.slug, retiredOrgId: first.orgId });

      // The fresh organisation: exactly the seed, nothing of the visitor's.
      expect(await seededCounts(second)).toEqual(first.counts);
      expect(
        await count("residents where org_id = $1 and full_name = 'Visitor Made'", [second]),
      ).toBe(0);
      expect(
        await count("memberships where org_id = $1 and role = 'warden' and status = 'active'", [
          second,
        ]),
      ).toBe(1);
      expect(
        await count("invoice_lines where org_id = $1 and description = $2", [
          second,
          "Visitor's fee",
        ]),
      ).toBe(0);
      expect(await demoSessions()).toBe(0);
      expect(await demoMail()).toBe(0);

      // The retired one: its slug, no active member, a closed subscription, one audit row.
      const retired = await one<{ slug: string; is_demo: boolean }>(
        "select slug, is_demo from organizations where id = $1",
        [first.orgId],
      );
      expect(retired).toEqual({ slug: retiredSlug(clock.now()), is_demo: true });
      expect(
        await count("memberships where org_id = $1 and status = 'active'", [first.orgId]),
      ).toBe(0);
      const subscription = await one<{ status: string; purge_after: Date; purged_at: Date | null }>(
        "select status, purge_after, purged_at from subscriptions where org_id = $1",
        [first.orgId],
      );
      expect(subscription.status).toBe("closed");
      expect(subscription.purged_at).toBeNull();
      expect(subscription.purge_after.getTime()).toBe(clock.now().getTime() + KEEP_DAYS * DAY);
      const audit = await admin.query<{ actor_user_id: string | null; after: { slug: string } }>(
        "select actor_user_id, after from audit_log where org_id = $1 and action = 'demo.retired'",
        [first.orgId],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]!.actor_user_id).toBeNull();
      expect(audit.rows[0]!.after.slug).toBe(retiredSlug(clock.now()));
    },
    LONG,
  );

  // AC7
  it("a second reset the same day does nothing", async () => {
    const response = await call(route.POST, `Bearer ${SECRET}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ orgId: second, slug: site.slug, retiredOrgId: null });
    expect((await liveOrg()).id).toBe(second);
    expect(await count("organizations where slug like $1", [`${site.slug}%`])).toBe(2);
  });

  // AC7
  it("a wrong or missing bearer is 401 and nothing changes; GET is 405", async () => {
    clock.advance(DAY); // a new day: the right bearer would rotate
    for (const auth of [undefined, "Bearer wrong", `Bearer ${SECRET}x`, SECRET]) {
      const response = await call(route.POST, auth);
      expect(response.status).toBe(401);
    }
    const get = await call(route.GET as never, `Bearer ${SECRET}`, "GET");
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
    expect((await liveOrg()).id).toBe(second);
    expect(await count("organizations where slug like $1", [`${site.slug}%`])).toBe(2);
  });

  // AC7
  it(
    "two concurrent resets produce one rotation",
    async () => {
      const results = await Promise.all([demo.resetDemo(deps), demo.resetDemo(deps)]);
      expect(results.filter((result) => result.retiredOrgId === second)).toHaveLength(1);
      // The other one found the lock taken (or, after it, the day's rotation done).
      expect(results.filter((result) => result.retiredOrgId === null)).toHaveLength(1);
      expect(await count("organizations where slug = $1", [retiredSlug(clock.now())])).toBe(1);
      expect(await count("organizations where slug like $1", [`${site.slug}%`])).toBe(3);
      const third = (await liveOrg()).id;
      expect(third).not.toBe(second);
      expect(await seededCounts(third)).toEqual(first.counts);
    },
    LONG,
  );

  // AC7
  it(
    "purges a retired demo organisation past its keep days, and never the live one",
    async () => {
      // One of the first organisation's stored files, to see it go.
      const file = await one<{ storage_key: string }>(
        "select storage_key from documents where org_id = $1 and status <> 'purged' limit 1",
        [first.orgId],
      );
      expect((await storage.readHead(file.storage_key, 4)).exists).toBe(true);
      const live = (await liveOrg()).id;

      // Keep days after the first rotation: the first retired organisation is due, the second
      // (retired a day later) is not.
      clock.set(new Date(start + DAY + KEEP_DAYS * DAY + 3_600_000));
      const result = await demo.resetDemo(deps);
      expect(result.retiredOrgId).toBe(live);
      expect(result.purgedOrgIds).toEqual([first.orgId]);

      const purged = await one<{ slug: string; name: string }>(
        "select slug, name from organizations where id = $1",
        [first.orgId],
      );
      expect(purged.name).toBe("Deleted organisation");
      expect(purged.slug.startsWith("deleted-")).toBe(true);
      expect(
        (
          await one<{ purged_at: Date | null }>(
            "select purged_at from subscriptions where org_id = $1",
            [first.orgId],
          )
        ).purged_at,
      ).not.toBeNull();
      // Files deleted, personal columns anonymised, audit kept.
      expect((await storage.readHead(file.storage_key, 4)).exists).toBe(false);
      expect(await count("documents where org_id = $1 and status <> 'purged'", [first.orgId])).toBe(
        0,
      );
      expect(
        await count(
          "residents where org_id = $1 and (email like $2 or full_name = 'Visitor Made')",
          [first.orgId, `%@${site.emailDomain}`],
        ),
      ).toBe(0);
      expect(
        await count("audit_log where org_id = $1 and action = 'demo.retired'", [first.orgId]),
      ).toBe(1);
      expect(
        await count(
          "audit_log where org_id = $1 and action = 'org.purged' and actor_user_id is null",
          [first.orgId],
        ),
      ).toBe(1);

      // The second retired organisation is kept; the live one is refused outright (A104).
      expect(
        (
          await one<{ purged_at: Date | null }>(
            "select purged_at from subscriptions where org_id = $1",
            [second],
          )
        ).purged_at,
      ).toBeNull();
      const { purgeRetiredDemo } = await import("@/server/platform/purge");
      const current = (await liveOrg()).id;
      await expect(
        purgeRetiredDemo(current, { database, storage, clock }, `${site.slug}-retired-`),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        purgeRetiredDemo(current, { database, storage, clock }, site.slug),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await seededCounts(current)).toEqual(first.counts);
    },
    LONG,
  );

  // AC7
  it("is 404 without DEMO_MODE or without a secret", async () => {
    const before = (await liveOrg()).id;
    clock.advance(DAY);
    const cases: Record<string, string>[] = [{ DEMO_MODE: "false" }, { JOB_RUNNER_SECRET: "" }];
    for (const overrides of cases) {
      vi.resetModules();
      stubEnv(overrides);
      const reloaded = await import("@/app/api/demo/reset/route");
      const response = await call(reloaded.POST, `Bearer ${SECRET}`);
      expect(response.status).toBe(404);
    }
    expect((await liveOrg()).id).toBe(before);
  });

  // review-round-1 AC3: the live end-to-end suite ends with a forced reset, so what it wrote
  // never stays in the shared demo, even when the nightly reset already ran that day.
  it(
    "a forced reset rotates again the same day; an unforced one still does nothing",
    async () => {
      vi.resetModules();
      stubEnv();
      const reloaded = await import("@/app/api/demo/reset/route");
      const post = (query: string) =>
        reloaded.POST(
          new Request(`http://localhost/api/demo/reset${query}`, {
            method: "POST",
            headers: { authorization: `Bearer ${SECRET}` },
          }),
          undefined as never,
        );

      clock.advance(DAY);
      const nightly = (await (await post("")).json()) as { orgId: string; retiredOrgId: string };
      expect(nightly.retiredOrgId).not.toBeNull();
      const again = (await (await post("")).json()) as { orgId: string; retiredOrgId: null };
      expect(again).toMatchObject({ orgId: nightly.orgId, retiredOrgId: null });
      // Any other value of `force` is not a forced reset.
      const notForced = (await (await post("?force=true")).json()) as { retiredOrgId: null };
      expect(notForced.retiredOrgId).toBeNull();

      const forced = await post("?force=1");
      expect(forced.status).toBe(200);
      const body = (await forced.json()) as { orgId: string; retiredOrgId: string };
      expect(body.retiredOrgId).toBe(nightly.orgId);
      expect(body.orgId).not.toBe(nightly.orgId);
      expect((await liveOrg()).id).toBe(body.orgId);
      // Retired under the day's slug plus the time; a visitor's records went with it.
      const retired = await one<{ slug: string }>("select slug from organizations where id = $1", [
        nightly.orgId,
      ]);
      expect(retired.slug).toMatch(new RegExp(`^${retiredSlug(clock.now())}-\\d{9}$`));
    },
    LONG,
  );
});
