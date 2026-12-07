import "server-only";
import { z } from "zod";
import { formatDay } from "@/lib/stays";
import type { Transaction } from "../../db/tenant";
import {
  expensesCount,
  expensesPage,
  expenseWhere,
  listExpensesSchema,
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_MODE_LABELS,
} from "../../expenses";
import type { AuthzCtx } from "../../identity/authorize";
import type { Permission } from "../../identity/permissions";
import { METRIC_PERMISSIONS } from "../command-centre";
import { scopedActiveProperties } from "../common";
import {
  arrivalsFiltersSchema,
  departuresFiltersSchema,
  occupancyFiltersSchema,
  overdueFiltersSchema,
  ticketsFiltersSchema,
  vacancyFiltersSchema,
} from "../lists";
import { arrivalsCount, arrivalsPage } from "../metrics/arrivals";
import { departuresCount, departuresPage } from "../metrics/departures";
import { occupancyCount, occupancyPage } from "../metrics/occupancy";
import { overdueAll } from "../metrics/overdue";
import { ticketsCount, ticketsPage } from "../metrics/tickets";
import { vacancyCount, vacancyPage } from "../metrics/vacancy";
import { financeFigures, financeFiltersSchema, financeLines } from "../finance";
import type { Cell, Column } from "./format";

/*
 * The exportable reports (spec "Report exports"): each with its own permissions, filters,
 * columns and one reader that is the drill-down's own query, so an export's rows are the list's
 * rows (AC13). No second definition of any metric lives here.
 */

export const REPORTS = [
  "occupancy",
  "vacancy",
  "arrivals",
  "overdue",
  "tickets",
  "expenses",
  "departures",
  "finance",
] as const;
export type ReportName = (typeof REPORTS)[number];

export type ReportFilters = Record<string, string | number>;

/** A report read at one instant: its row count, then the rows in the list's order. */
export interface OpenReport {
  count: number;
  read(offset: number, limit: number): Promise<Cell[][]>;
}

export interface ReportDef {
  title: string;
  /** Beyond `report.export`. */
  permissions: readonly Permission[];
  columns: readonly Column[];
  /** Validates the filters (a list's own schema, `page` dropped). */
  parse(filters: unknown): ReportFilters;
  open(tx: Transaction, ctx: AuthzCtx, filters: ReportFilters, now: Date): Promise<OpenReport>;
  /** The filters in words, for the PDF and Your exports. */
  describe(filters: ReportFilters): string[];
}

const text = (heading: string): Column => ({ header: heading, type: "text" });
const date = (heading: string): Column => ({ header: heading, type: "date" });
const money = (heading: string): Column => ({ header: heading, type: "money" });
const int = (heading: string): Column => ({ header: heading, type: "int" });

/** Parses with the list's schema, then keeps the filter values (never `page`, never undefined). */
function parseWith(schema: z.ZodType, filters: unknown): ReportFilters {
  const parsed = schema.parse(filters) as Record<string, unknown>;
  const out: ReportFilters = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key !== "page" && value !== undefined && value !== null)
      out[key] = value as string | number;
  }
  return out;
}

const propertyWords = (f: ReportFilters) => (f.propertyId ? ["One property"] : ["All properties"]);

const PRIORITY: Record<string, string> = {
  emergency: "Emergency",
  high: "High",
  normal: "Normal",
  low: "Low",
};
const STATUS: Record<string, string> = {
  open: "Open",
  assigned: "Assigned",
  in_progress: "In progress",
  reopened: "Reopened",
};

const propertyOf = (f: ReportFilters) => (f.propertyId as string | undefined) ?? undefined;

export const CATALOGUE: Record<ReportName, ReportDef> = {
  occupancy: {
    title: "Occupancy",
    permissions: METRIC_PERMISSIONS.occupancy,
    columns: [text("Property"), text("Room"), text("Bed"), text("Resident"), date("Check-in date")],
    parse: (f) => parseWith(occupancyFiltersSchema, f),
    async open(tx, ctx, f) {
      const counted = await scopedActiveProperties(tx, ctx, propertyOf(f));
      return {
        count: await occupancyCount(tx, counted),
        read: async (offset, limit) =>
          (await occupancyPage(tx, counted, offset, limit)).map((r) => [
            r.propertyName,
            r.roomNumber,
            r.bedCode,
            r.residentName,
            r.checkedInOn,
          ]),
      };
    },
    describe: propertyWords,
  },
  vacancy: {
    title: "Sellable vacancy",
    permissions: METRIC_PERMISSIONS.vacancy,
    columns: [
      text("Property"),
      text("Room"),
      text("Bed"),
      text("Room type"),
      money("Monthly rate (₹)"),
    ],
    parse: (f) => parseWith(vacancyFiltersSchema, f),
    async open(tx, ctx, f, now) {
      const counted = await scopedActiveProperties(tx, ctx, propertyOf(f));
      return {
        count: await vacancyCount(tx, counted, now),
        read: async (offset, limit) =>
          (await vacancyPage(tx, counted, now, offset, limit)).map((r) => [
            r.propertyName,
            r.roomNumber,
            r.bedCode,
            r.roomTypeName,
            r.monthlyPaise,
          ]),
      };
    },
    describe: propertyWords,
  },
  arrivals: {
    title: "Arrivals",
    permissions: METRIC_PERMISSIONS.arrivals,
    columns: [text("Property"), text("Bed"), text("Resident"), date("Start date"), text("Late")],
    parse: (f) => parseWith(arrivalsFiltersSchema, f),
    async open(tx, ctx, f, now) {
      const counted = await scopedActiveProperties(tx, ctx, propertyOf(f));
      const windowDays = Number(f.window);
      return {
        count: await arrivalsCount(tx, counted, now, windowDays),
        read: async (offset, limit) =>
          (await arrivalsPage(tx, counted, now, windowDays, offset, limit)).map((r) => [
            r.propertyName,
            `${r.roomNumber} / ${r.bedCode}`,
            r.residentName,
            r.startDate,
            r.late ? "Yes" : "No",
          ]),
      };
    },
    describe: (f) => [...propertyWords(f), `Next ${f.window} days`],
  },
  overdue: {
    title: "Overdue dues",
    permissions: METRIC_PERMISSIONS.overdue,
    columns: [
      text("Invoice number"),
      text("Resident"),
      text("Property"),
      date("Due date"),
      int("Days overdue"),
      money("Amount due (₹)"),
    ],
    parse: (f) => parseWith(overdueFiltersSchema, f),
    async open(tx, ctx, f, now) {
      const counted = await scopedActiveProperties(tx, ctx, propertyOf(f));
      const all = await overdueAll(tx, counted, now, Number(f.minDays ?? 0));
      return {
        count: all.length,
        read: async (offset, limit) =>
          all
            .slice(offset, offset + limit)
            .map((r) => [
              r.number,
              r.residentName,
              r.propertyName,
              r.dueDate,
              r.daysOverdue,
              r.amountDuePaise,
            ]),
      };
    },
    describe: (f) => [
      ...propertyWords(f),
      ...(f.minDays !== undefined ? [`At least ${f.minDays} days overdue`] : []),
    ],
  },
  tickets: {
    title: "Open tickets",
    permissions: METRIC_PERMISSIONS.tickets,
    columns: [
      text("Property"),
      text("Title"),
      text("Priority"),
      text("Status"),
      text("Assignee"),
      date("Opened on"),
      int("Age (days)"),
    ],
    parse: (f) => parseWith(ticketsFiltersSchema, f),
    async open(tx, ctx, f, now) {
      const counted = await scopedActiveProperties(tx, ctx, propertyOf(f));
      const filters = { priority: f.priority as "high" | undefined };
      return {
        count: await ticketsCount(tx, counted, filters),
        read: async (offset, limit) =>
          (await ticketsPage(tx, counted, now, filters, offset, limit)).map((r) => [
            r.propertyName,
            r.title,
            PRIORITY[r.priority] ?? r.priority,
            STATUS[r.status] ?? r.status,
            r.assigneeName ?? "Unassigned",
            r.openedOn,
            r.ageDays,
          ]),
      };
    },
    describe: (f) => [
      ...propertyWords(f),
      ...(f.priority ? [`Priority ${PRIORITY[String(f.priority)] ?? f.priority}`] : []),
    ],
  },
  expenses: {
    title: "Expenses",
    permissions: ["report.finance"],
    columns: [
      date("Date"),
      text("Property"),
      text("Category"),
      text("Vendor"),
      money("Amount (₹)"),
      text("Paid by"),
      text("Description"),
      text("Receipt"),
      text("Voided"),
      text("Void reason"),
    ],
    parse: (f) => parseWith(listExpensesSchema, f),
    async open(tx, ctx, f) {
      const { page: _page, ...filters } = listExpensesSchema.parse(f);
      void _page;
      const where = await expenseWhere(tx, ctx, filters);
      return {
        count: await expensesCount(tx, where),
        read: async (offset, limit) =>
          (await expensesPage(tx, where, offset, limit)).map((r) => [
            r.spentOn,
            r.propertyName,
            EXPENSE_CATEGORY_LABELS[r.category],
            r.vendor,
            r.amountPaise,
            EXPENSE_MODE_LABELS[r.mode],
            r.description,
            r.receiptDocumentId ? "Yes" : "No",
            r.voided ? "Yes" : "No",
            r.voidReason,
          ]),
      };
    },
    describe: (f) => [
      ...propertyWords(f),
      ...(f.category ? [`Category ${EXPENSE_CATEGORY_LABELS[f.category as "other"]}`] : []),
      ...(f.mode ? [`Paid by ${EXPENSE_MODE_LABELS[f.mode as "cash"]}`] : []),
      ...(f.from ? [`From ${formatDay(String(f.from))}`] : []),
      ...(f.to ? [`To ${formatDay(String(f.to))}`] : []),
      `Void expenses: ${f.voided === "include" ? "shown" : f.voided === "only" ? "only" : "hidden"}`,
    ],
  },
  departures: {
    title: "Departures",
    permissions: METRIC_PERMISSIONS.departures,
    columns: [text("Property"), text("Bed"), text("Resident"), date("Exit date"), text("Late")],
    parse: (f) => parseWith(departuresFiltersSchema, f),
    async open(tx, ctx, f, now) {
      const counted = await scopedActiveProperties(tx, ctx, propertyOf(f));
      const windowDays = Number(f.window);
      return {
        count: await departuresCount(tx, counted, now, windowDays),
        read: async (offset, limit) =>
          (await departuresPage(tx, counted, now, windowDays, offset, limit)).map((r) => [
            r.propertyName,
            `${r.roomNumber} / ${r.bedCode}`,
            r.residentName,
            r.exitDate,
            r.late ? "Yes" : "No",
          ]),
      };
    },
    describe: (f) => [...propertyWords(f), `Next ${f.window} days`],
  },
  finance: {
    title: "Finance report",
    permissions: ["report.finance"],
    columns: [text("Section"), text("Line"), money("Amount (₹)")],
    parse: (f) => parseWith(financeFiltersSchema, f),
    async open(tx, ctx, f, now) {
      const report = await financeFigures(tx, ctx, financeFiltersSchema.parse(f), now);
      const lines = financeLines(report);
      return {
        count: lines.length,
        read: async (offset, limit) =>
          lines.slice(offset, offset + limit).map((l) => [l.section, l.line, l.paise]),
      };
    },
    describe: (f) => [
      ...propertyWords(f),
      `From ${formatDay(String(f.from))}`,
      `To ${formatDay(String(f.to))}`,
    ],
  },
};
