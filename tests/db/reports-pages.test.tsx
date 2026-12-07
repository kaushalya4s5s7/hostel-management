import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { database, pool, type Org } from "../support/inventory";
import { newProperty, placeStay, reportClock, reportOrg } from "../support/reports";

/**
 * The Reports and Expenses pages with bad filter values in the URL (dashboard-and-reports, review
 * fix): each renders with a message and the default, never an error page. The pages run as
 * written (real services, real database); only the session and the service dependencies (pool,
 * clock, limits) are stand-ins.
 */
const state = vi.hoisted(() => ({ ctx: null as unknown }));
const deps = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("next/navigation", () => ({
  forbidden: () => {
    throw new Error("forbidden");
  },
  notFound: () => {
    throw new Error("notFound");
  },
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => "/",
}));
vi.mock("@/server/identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/identity")>()),
  getPageCtx: async () => state.ctx,
}));
vi.mock("@/server/reports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/reports")>();
  const wrap =
    <R,>(fn: (ctx: never, input: never, d: never) => R) =>
    (ctx: never, input?: never) =>
      fn(ctx, input as never, deps.value as never);
  return {
    ...actual,
    listOccupancy: wrap(actual.listOccupancy as never),
    listVacancy: wrap(actual.listVacancy as never),
    listTickets: wrap(actual.listTickets as never),
    listArrivals: wrap(actual.listArrivals as never),
    listOverdue: wrap(actual.listOverdue as never),
    listReportProperties: (ctx: never) => actual.listReportProperties(ctx, deps.value as never),
  };
});
vi.mock("@/server/expenses", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/expenses")>();
  return {
    ...actual,
    receiptLimits: () => ({ maxBytes: 1000 }),
    listExpenses: (ctx: never, input: never) =>
      actual.listExpenses(ctx, input, deps.value as never),
  };
});
vi.mock("@/server/inventory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/inventory")>();
  return {
    ...actual,
    listProperties: (ctx: never) => actual.listProperties(ctx, {}, { database }),
  };
});

afterAll(() => pool.end());

let org: Org;
beforeAll(async () => {
  org = await reportOrg("rpages");
  const property = await newProperty(org, "PG-1", 2);
  await placeStay(org, {
    propertyId: property.propertyId,
    bedId: property.bedIds[0]!,
    from: "2027-01-12",
    expected: true,
  });
  deps.value = {
    database,
    clock: reportClock(),
    limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100, DASHBOARD_WINDOW_DAYS: 7 },
  };
  state.ctx = org.ownerCtx;
});

async function render(
  load: () => Promise<{ default: (props: never) => Promise<React.ReactElement> }>,
  query: Record<string, string>,
) {
  const page = (await load()).default;
  const element = await page({
    params: Promise.resolve({ orgSlug: org.slug }),
    searchParams: Promise.resolve(query),
  } as never);
  return renderToStaticMarkup(element);
}

describe("bad filter values in the URL", () => {
  // AC3
  it.each(["0", "32", "abc", "1.5"])(
    "arrivals?window=%s shows a message and the default window",
    async (window) => {
      const html = await render(() => import("../../src/app/o/[orgSlug]/reports/arrivals/page"), {
        window,
      });
      expect(html).toContain("Days ahead must be from 1 to 31");
      expect(html).toContain("1 expected arrival");
    },
  );

  it("arrivals?window=1 is fine and shows no message", async () => {
    const html = await render(() => import("../../src/app/o/[orgSlug]/reports/arrivals/page"), {
      window: "1",
    });
    expect(html).not.toContain("Days ahead must be");
  });

  // AC4
  it.each(["400", "-1", "x"])(
    "overdue?minDays=%s shows a message and ignores the filter",
    async (minDays) => {
      const html = await render(() => import("../../src/app/o/[orgSlug]/reports/overdue/page"), {
        minDays,
      });
      expect(html).toContain("Days overdue must be from 0 to 365");
    },
  );

  // AC12
  it("expenses?from>to shows a message and drops the dates", async () => {
    const html = await render(() => import("../../src/app/o/[orgSlug]/expenses/page"), {
      from: "2027-02-01",
      to: "2027-01-01",
    });
    expect(html).toContain("The last date is before the first");
    expect(html).not.toContain('value="2027-02-01"');
  });

  it("expenses with a malformed date shows a message", async () => {
    const html = await render(() => import("../../src/app/o/[orgSlug]/expenses/page"), {
      from: "2027-13-45",
    });
    expect(html).toContain("A date was not valid");
  });

  it("the expense filter's date fields limit each other", async () => {
    const html = await render(() => import("../../src/app/o/[orgSlug]/expenses/page"), {
      from: "2027-01-01",
      to: "2027-02-01",
    });
    expect(html).toMatch(/id="from"[^>]*max="2027-02-01"/);
    expect(html).toMatch(/id="to"[^>]*min="2027-01-01"/);
  });
});

describe("the drill-downs say when they were computed (Time and scope)", () => {
  it.each(["occupancy", "vacancy", "arrivals", "overdue", "tickets"])(
    "reports/%s shows As of",
    async (name) => {
      const html = await render(() => import(`../../src/app/o/[orgSlug]/reports/${name}/page`), {});
      // The fake clock stands at 04:00 UTC, which is 9:30 in India.
      expect(html).toContain("As of 9:30 am");
    },
  );
});
