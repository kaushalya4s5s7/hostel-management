import "server-only";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { normalizePhone } from "@/lib/residents";
import { paiseToRupees, rupeesToPaise } from "@/lib/money";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { properties } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { assertQuota } from "../subscriptions/quota";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { countBeds } from "./counts";
import { propertyHasActiveStays } from "./stays";
import {
  assertPropertyWritable,
  authorizeProperty,
  idField,
  loadProperty,
  reasonField,
  uniqueViolation,
  type InventoryDeps,
  type PropertyRecord,
} from "./common";

/*
 * Properties (F1.1, F1.2, spec "Properties"): create, edit with policies, list in scope with
 * the physical and sellable counts. Reads need `property.view` (every staff role, in scope);
 * writes `property.manage`.
 */

export const PROPERTY_MODES = ["pg", "hostel", "coliving"] as const;
export type PropertyMode = (typeof PROPERTY_MODES)[number];
export const PROPERTY_MODE_LABELS: Record<PropertyMode, string> = {
  pg: "PG",
  hostel: "Hostel",
  coliving: "Co-living",
};

function validTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** A whole number in a range; a blank field arrives as null. */
function wholeNumber(label: string, min: number, max: number) {
  return z
    .number({ error: `Enter ${label}.` })
    .int(`${label[0]!.toUpperCase()}${label.slice(1)} must be a whole number.`)
    .min(min, `Use ${min} or more.`)
    .max(max, `Use ${max} or less.`);
}

const policyShape = {
  noticeDays: wholeNumber("the notice days", 0, 365).default(30),
  billingDay: wholeNumber("the billing day", 1, 28).default(1),
  graceDays: wholeNumber("the grace days", 0, 60).default(5),
  // Rupees as typed; stored as paise.
  lateFeeRupees: z
    .number({ error: "Enter the late fee in rupees." })
    .min(0, "The late fee can't be negative.")
    .max(100_000, "Use ₹1,00,000 or less.")
    .default(0),
  holdHours: wholeNumber("the hold hours", 0, 720).default(48),
  checkoutRetentionDays: wholeNumber("the retention days", 0, 3650).default(90),
};

/**
 * An optional office contact (resident-portal, [added] A142): left out → unchanged on edit; blank
 * → cleared; otherwise validated. Phones are normalised to E.164 like a resident's.
 */
const blankToNull = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? null : value;

const optionalPhone = (label: string) =>
  z.preprocess(
    blankToNull,
    z
      .string({ error: `Enter ${label}.` })
      .trim()
      .max(30, "Use at most 30 characters.")
      .transform((value, ctx) => {
        const phone = normalizePhone(value);
        if (!phone) {
          ctx.addIssue({
            code: "custom",
            message: "Enter a phone number like 98765 43210, or with a country code (+44…).",
          });
          return z.NEVER;
        }
        return phone;
      })
      .nullable()
      .optional(),
  );

const contactShape = {
  officePhone: optionalPhone("the office phone"),
  emergencyPhone: optionalPhone("the emergency phone"),
  officeEmail: z.preprocess(
    blankToNull,
    z
      .string({ error: "Enter an email address." })
      .trim()
      .toLowerCase()
      .max(254, "Use at most 254 characters.")
      .pipe(z.email("Enter an email address like name@example.com."))
      .nullable()
      .optional(),
  ),
  officeHours: z.preprocess(
    blankToNull,
    z
      .string({ error: "Enter the office hours." })
      .trim()
      .max(120, "Use at most 120 characters.")
      .nullable()
      .optional(),
  ),
};

const propertyFields = {
  name: z
    .string({ error: "Enter a name." })
    .trim()
    .min(1, "Enter a name.")
    .max(100, "Use at most 100 characters."),
  // Stored upper case (spec): normalise first, then check the format.
  code: z
    .string({ error: "Enter a code." })
    .trim()
    .transform((value) => value.toUpperCase())
    .pipe(
      z
        .string()
        .regex(/^[A-Z0-9-]{2,12}$/, "Use 2 to 12 letters, digits or hyphens (A-Z, 0-9, -)."),
    ),
  address: z
    .string({ error: "Enter an address." })
    .trim()
    .min(1, "Enter an address.")
    .max(300, "Use at most 300 characters."),
  timezone: z
    .string()
    .trim()
    .max(64)
    .refine(validTimeZone, "Choose a valid time zone, like Asia/Kolkata.")
    .default(DEFAULT_TIME_ZONE),
  mode: z.enum(PROPERTY_MODES, { error: "Choose PG, hostel or co-living." }),
  ...policyShape,
  ...contactShape,
};

export const createPropertySchema = z.strictObject(propertyFields);
export const updatePropertySchema = z.strictObject({ propertyId: idField, ...propertyFields });
export const propertyIdSchema = z.strictObject({ propertyId: idField });

const MESSAGES = {
  CODE_TAKEN: "Another property here already uses this code.",
} as const;

export interface PropertySummary {
  id: string;
  code: string;
  name: string;
  mode: PropertyMode;
  status: "active" | "archived";
  physicalBeds: number;
  sellableBeds: number;
}

export interface PropertyList {
  properties: PropertySummary[];
  /** The sums of the rows above (AC3). */
  totals: { physicalBeds: number; sellableBeds: number };
}

export interface PropertyDetail {
  id: string;
  code: string;
  name: string;
  address: string;
  timezone: string;
  mode: PropertyMode;
  status: "active" | "archived";
  noticeDays: number;
  billingDay: number;
  graceDays: number;
  lateFeeRupees: number;
  holdHours: number;
  checkoutRetentionDays: number;
  officePhone: string | null;
  emergencyPhone: string | null;
  officeEmail: string | null;
  officeHours: string | null;
  archivedAt: Date | null;
}

function detailOf(row: PropertyRecord): PropertyDetail {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    address: row.address,
    timezone: row.timezone,
    mode: row.mode,
    status: row.status,
    noticeDays: row.noticeDays,
    billingDay: row.billingDay,
    graceDays: row.graceDays,
    lateFeeRupees: paiseToRupees(row.lateFeePaise),
    holdHours: row.holdHours,
    checkoutRetentionDays: row.checkoutRetentionDays,
    officePhone: row.officePhone,
    emergencyPhone: row.emergencyPhone,
    officeEmail: row.officeEmail,
    officeHours: row.officeHours,
    archivedAt: row.archivedAt,
  };
}

/** What an audit row keeps of a property: its fields, never more. */
function snapshotOf(row: PropertyRecord) {
  return {
    code: row.code,
    name: row.name,
    mode: row.mode,
    timezone: row.timezone,
    status: row.status,
    noticeDays: row.noticeDays,
    billingDay: row.billingDay,
    graceDays: row.graceDays,
    lateFeePaise: row.lateFeePaise,
    holdHours: row.holdHours,
    checkoutRetentionDays: row.checkoutRetentionDays,
    officePhone: row.officePhone,
    emergencyPhone: row.emergencyPhone,
    officeEmail: row.officeEmail,
    officeHours: row.officeHours,
  };
}

function valuesOf(input: z.output<typeof createPropertySchema>) {
  return {
    code: input.code,
    name: input.name,
    address: input.address,
    timezone: input.timezone,
    mode: input.mode,
    noticeDays: input.noticeDays,
    billingDay: input.billingDay,
    graceDays: input.graceDays,
    lateFeePaise: rupeesToPaise(input.lateFeeRupees),
    holdHours: input.holdHours,
    checkoutRetentionDays: input.checkoutRetentionDays,
    // Only the contacts the caller sent (a blank one arrives as null and clears the column).
    ...(input.officePhone !== undefined ? { officePhone: input.officePhone } : {}),
    ...(input.emergencyPhone !== undefined ? { emergencyPhone: input.emergencyPhone } : {}),
    ...(input.officeEmail !== undefined ? { officeEmail: input.officeEmail } : {}),
    ...(input.officeHours !== undefined ? { officeHours: input.officeHours } : {}),
  };
}

function mapTaken(error: unknown): never {
  if (uniqueViolation(error) === "properties_org_code_key") {
    throw new AppError("CODE_TAKEN", MESSAGES.CODE_TAKEN, { code: [MESSAGES.CODE_TAKEN] });
  }
  throw error;
}

/**
 * `createProperty` (`property.manage`, AC1): name, code (unique in the organisation, any case),
 * address, time zone, mode and the policies (rupees → paise). A duplicate code → `CODE_TAKEN`
 * from the unique constraint; beyond the plan's property quota → `PLAN_LIMIT_PROPERTIES`. Audited as `property.created`.
 */
export async function createProperty(
  ctx: AuthzCtx,
  rawInput: z.input<typeof createPropertySchema>,
  deps: InventoryDeps = {},
): Promise<{ propertyId: string }> {
  authorize(ctx, "property.manage");
  const input = createPropertySchema.parse(rawInput);
  try {
    return await withTenant(
      ctx,
      async (tx) => {
        await assertQuota(tx, ctx.orgId, { properties: 1 });
        const [row] = await tx
          .insert(properties)
          .values({ orgId: ctx.orgId, ...valuesOf(input) })
          .returning();
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "property.created",
          entity: { type: "property", id: row!.id },
          propertyId: row!.id,
          after: snapshotOf(row!),
        });
        return { propertyId: row!.id };
      },
      deps.database ?? db(),
    );
  } catch (error) {
    return mapTaken(error);
  }
}

/**
 * `updateProperty` (`property.manage`, AC1): the same fields as create; a property outside the
 * caller's scope or another organisation's → `NOT_FOUND`; an archived property is read-only
 * (`INVALID_TRANSITION`). Audited as `property.updated` with before and after.
 */
export async function updateProperty(
  ctx: AuthzCtx,
  rawInput: z.input<typeof updatePropertySchema>,
  deps: InventoryDeps = {},
): Promise<{ propertyId: string }> {
  const { propertyId, ...fields } = updatePropertySchema.parse(rawInput);
  authorizeProperty(ctx, "property.manage", propertyId);
  try {
    return await withTenant(
      ctx,
      async (tx) => {
        const before = await assertPropertyWritable(
          tx,
          ctx,
          "property.manage",
          propertyId,
          "update",
        );
        const [after] = await tx
          .update(properties)
          .set({ ...valuesOf(fields), updatedAt: new Date() })
          .where(and(eq(properties.id, propertyId), eq(properties.orgId, ctx.orgId)))
          .returning();
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "property.updated",
          entity: { type: "property", id: propertyId },
          propertyId,
          before: snapshotOf(before),
          after: snapshotOf(after!),
        });
        return { propertyId };
      },
      deps.database ?? db(),
    );
  } catch (error) {
    return mapTaken(error);
  }
}

/**
 * The properties in the caller's scope with their physical and sellable beds, from one
 * aggregate query, and the portfolio totals (their sums, AC3). Archived ones are listed only on
 * request. A staff member scoped to no property gets an empty list, not an error.
 */
export async function listProperties(
  ctx: AuthzCtx,
  options: { includeArchived?: boolean } = {},
  deps: InventoryDeps = {},
): Promise<PropertyList> {
  authorize(ctx, "property.view");
  const scope = ctx.propertyScope;
  if (scope !== "all" && scope.length === 0) {
    return { properties: [], totals: { physicalBeds: 0, sellableBeds: 0 } };
  }
  return withTenant(
    ctx,
    async (tx) => {
      const rows = await tx
        .select({
          id: properties.id,
          code: properties.code,
          name: properties.name,
          mode: properties.mode,
          status: properties.status,
        })
        .from(properties)
        .where(
          and(
            eq(properties.orgId, ctx.orgId),
            scope === "all" ? undefined : inArray(properties.id, [...scope]),
            options.includeArchived ? undefined : ne(properties.status, "archived"),
          ),
        )
        .orderBy(asc(properties.name), asc(properties.code));
      const counts = await countBeds(
        tx,
        rows.map((row) => row.id),
      );
      const list = rows.map((row) => ({
        ...row,
        physicalBeds: counts.get(row.id)?.physical ?? 0,
        sellableBeds: counts.get(row.id)?.sellable ?? 0,
      }));
      return {
        properties: list,
        totals: {
          physicalBeds: list.reduce((sum, row) => sum + row.physicalBeds, 0),
          sellableBeds: list.reduce((sum, row) => sum + row.sellableBeds, 0),
        },
      };
    },
    deps.database ?? db(),
  );
}

/** One property in the caller's scope with its policies (the Settings page); else `NOT_FOUND`. */
export async function getProperty(
  ctx: AuthzCtx,
  rawInput: z.input<typeof propertyIdSchema>,
  deps: InventoryDeps = {},
): Promise<PropertyDetail> {
  const { propertyId } = propertyIdSchema.parse(rawInput);
  authorizeProperty(ctx, "property.view", propertyId);
  return withTenant(
    ctx,
    async (tx) => detailOf(await loadProperty(tx, ctx, "property.view", propertyId)),
    deps.database ?? db(),
  );
}

const archivePropertySchema = z.strictObject({ propertyId: idField, reason: reasonField });
export { archivePropertySchema };

/**
 * `archiveProperty` (`property.manage`, AC5): needs a reason; the property becomes read-only
 * (every inventory write on it → `INVALID_TRANSITION`), disappears from the default list and
 * keeps every row. Refused with `HAS_ACTIVE_STAYS` while any bed has an active or held stay.
 * The property row is locked `FOR UPDATE`, so a concurrent write waits and then sees it
 * archived. There is no delete. Audited as `property.archived` with the reason.
 */
export async function archiveProperty(
  ctx: AuthzCtx,
  rawInput: z.input<typeof archivePropertySchema>,
  deps: InventoryDeps = {},
): Promise<{ propertyId: string }> {
  const { propertyId, reason } = archivePropertySchema.parse(rawInput);
  authorizeProperty(ctx, "property.manage", propertyId);
  return withTenant(
    ctx,
    async (tx) => {
      const before = await loadProperty(tx, ctx, "property.manage", propertyId, "update");
      if (before.status === "archived") {
        throw new AppError("INVALID_TRANSITION", "This property is already archived.");
      }
      if (await propertyHasActiveStays(tx, propertyId, (deps.clock ?? systemClock).now())) {
        throw new AppError(
          "HAS_ACTIVE_STAYS",
          "A bed in this property has a resident or a hold. End those first.",
        );
      }
      await tx
        .update(properties)
        .set({ status: "archived", archivedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(properties.id, propertyId), eq(properties.orgId, ctx.orgId)));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "property.archived",
        entity: { type: "property", id: propertyId },
        propertyId,
        reason,
        before: { status: "active" },
        after: { status: "archived" },
      });
      return { propertyId };
    },
    deps.database ?? db(),
  );
}
