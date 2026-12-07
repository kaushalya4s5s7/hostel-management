import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { blocks, floors } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import {
  assertPropertyWritable,
  authorizeProperty,
  idField,
  loadProperty,
  notFound,
  UUID,
  uniqueViolation,
  type InventoryDeps,
} from "./common";

/*
 * Blocks and floors (F1.1, spec "structure"): both optional, a duplicate name in the same
 * property → `NAME_TAKEN` (the unique constraint decides); the same name in another property is
 * fine. Reading needs `property.view`, writing `inventory.manage` on a writable property.
 */

const TAKEN = "This property already has one with that name.";

const nameField = (what: string) =>
  z
    .string({ error: `Enter a ${what}.` })
    .trim()
    .min(1, `Enter a ${what}.`)
    .max(60, "Use at most 60 characters.");

export const upsertBlockSchema = z.strictObject({
  propertyId: idField,
  /** Present to rename an existing block. */
  blockId: idField.optional(),
  name: nameField("name"),
});

export const upsertFloorSchema = z.strictObject({
  propertyId: idField,
  floorId: idField.optional(),
  label: nameField("label"),
  level: z
    .number({ error: "Enter the floor level." })
    .int("Use a whole number.")
    .min(-5, "Use -5 or more.")
    .max(200, "Use 200 or less."),
});

export interface Structure {
  blocks: { id: string; name: string }[];
  floors: { id: string; label: string; level: number }[];
}

function mapTaken(error: unknown, constraint: string): never {
  if (uniqueViolation(error) === constraint) {
    throw new AppError("NAME_TAKEN", TAKEN, { name: [TAKEN], label: [TAKEN] });
  }
  throw error;
}

/** A block on a caller's transaction: the row and its `block.created` audit row. */
export async function createBlockIn(
  tx: Transaction,
  actor: { orgId: string; userId: string; role: string },
  propertyId: string,
  name: string,
  extra: Record<string, unknown> = {},
): Promise<{ id: string }> {
  const [row] = await tx
    .insert(blocks)
    .values({ orgId: actor.orgId, propertyId, name })
    .returning({ id: blocks.id });
  await recordAudit(tx, {
    orgId: actor.orgId,
    actor: { userId: actor.userId, role: actor.role },
    action: "block.created",
    entity: { type: "block", id: row!.id },
    propertyId,
    after: { name, ...extra },
  });
  return { id: row!.id };
}

/** A floor on a caller's transaction: the row and its `floor.created` audit row. */
export async function createFloorIn(
  tx: Transaction,
  actor: { orgId: string; userId: string; role: string },
  propertyId: string,
  values: { label: string; level: number },
  extra: Record<string, unknown> = {},
): Promise<{ id: string }> {
  const [row] = await tx
    .insert(floors)
    .values({ orgId: actor.orgId, propertyId, ...values })
    .returning({ id: floors.id });
  await recordAudit(tx, {
    orgId: actor.orgId,
    actor: { userId: actor.userId, role: actor.role },
    action: "floor.created",
    entity: { type: "floor", id: row!.id },
    propertyId,
    after: { ...values, ...extra },
  });
  return { id: row!.id };
}

/** Create a block, or rename the one named by `blockId`. Audited `block.created` / `block.updated`. */
export async function upsertBlock(
  ctx: AuthzCtx,
  rawInput: z.input<typeof upsertBlockSchema>,
  deps: InventoryDeps = {},
): Promise<{ blockId: string }> {
  const input = upsertBlockSchema.parse(rawInput);
  authorizeProperty(ctx, "inventory.manage", input.propertyId);
  if (input.blockId !== undefined && !UUID.test(input.blockId)) throw notFound();
  try {
    return await withTenant(
      ctx,
      async (tx) => {
        await assertPropertyWritable(tx, ctx, "inventory.manage", input.propertyId);
        const actor = { userId: ctx.userId, role: ctx.role };
        if (input.blockId === undefined) {
          const row = await createBlockIn(
            tx,
            { orgId: ctx.orgId, ...actor },
            input.propertyId,
            input.name,
          );
          return { blockId: row.id };
        }
        const [before] = await tx
          .select({ name: blocks.name })
          .from(blocks)
          .where(and(eq(blocks.id, input.blockId), eq(blocks.propertyId, input.propertyId)));
        if (!before) throw notFound();
        await tx.update(blocks).set({ name: input.name }).where(eq(blocks.id, input.blockId));
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor,
          action: "block.updated",
          entity: { type: "block", id: input.blockId },
          propertyId: input.propertyId,
          before: { name: before.name },
          after: { name: input.name },
        });
        return { blockId: input.blockId };
      },
      deps.database ?? db(),
    );
  } catch (error) {
    return mapTaken(error, "blocks_property_name_key");
  }
}

/** Create a floor, or change the label and level of the one named by `floorId`. */
export async function upsertFloor(
  ctx: AuthzCtx,
  rawInput: z.input<typeof upsertFloorSchema>,
  deps: InventoryDeps = {},
): Promise<{ floorId: string }> {
  const input = upsertFloorSchema.parse(rawInput);
  authorizeProperty(ctx, "inventory.manage", input.propertyId);
  if (input.floorId !== undefined && !UUID.test(input.floorId)) throw notFound();
  try {
    return await withTenant(
      ctx,
      async (tx) => {
        await assertPropertyWritable(tx, ctx, "inventory.manage", input.propertyId);
        const actor = { userId: ctx.userId, role: ctx.role };
        const after = { label: input.label, level: input.level };
        if (input.floorId === undefined) {
          const row = await createFloorIn(
            tx,
            { orgId: ctx.orgId, ...actor },
            input.propertyId,
            after,
          );
          return { floorId: row.id };
        }
        const [before] = await tx
          .select({ label: floors.label, level: floors.level })
          .from(floors)
          .where(and(eq(floors.id, input.floorId), eq(floors.propertyId, input.propertyId)));
        if (!before) throw notFound();
        await tx.update(floors).set(after).where(eq(floors.id, input.floorId));
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor,
          action: "floor.updated",
          entity: { type: "floor", id: input.floorId },
          propertyId: input.propertyId,
          before,
          after,
        });
        return { floorId: input.floorId };
      },
      deps.database ?? db(),
    );
  } catch (error) {
    return mapTaken(error, "floors_property_label_key");
  }
}

/** The blocks and floors of a property in the caller's scope (`property.view`). */
export async function listStructure(
  ctx: AuthzCtx,
  rawInput: { propertyId: string },
  deps: InventoryDeps = {},
): Promise<Structure> {
  const { propertyId } = z.strictObject({ propertyId: idField }).parse(rawInput);
  authorizeProperty(ctx, "property.view", propertyId);
  return withTenant(
    ctx,
    async (tx) => {
      await loadProperty(tx, ctx, "property.view", propertyId);
      return {
        blocks: await tx
          .select({ id: blocks.id, name: blocks.name })
          .from(blocks)
          .where(eq(blocks.propertyId, propertyId))
          .orderBy(asc(blocks.name)),
        floors: await tx
          .select({ id: floors.id, label: floors.label, level: floors.level })
          .from(floors)
          .where(eq(floors.propertyId, propertyId))
          .orderBy(asc(floors.level), asc(floors.label)),
      };
    },
    deps.database ?? db(),
  );
}
