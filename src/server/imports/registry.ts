import "server-only";
import type { ImportKind } from "@/lib/imports/fields";
import type { KindHandler } from "./kinds";
import { inventoryKind } from "./inventory-kind";
import { residentsKind } from "./residents-kind";

/** The handler of each kind that can be imported now (each ticket adds its kind). */
const HANDLERS: Partial<Record<ImportKind, KindHandler>> = {
  residents: residentsKind,
  inventory: inventoryKind,
};

export function kindHandler(kind: ImportKind): KindHandler {
  const handler = HANDLERS[kind];
  if (!handler) throw new Error(`import kind ${kind} has no handler yet`);
  return handler;
}
