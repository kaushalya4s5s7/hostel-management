import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { redact } from "@/lib/redact";
import { sql } from "drizzle-orm";
import type { Transaction } from "../db/tenant";
import { currentRequestId } from "../request-context";

/** Who did it: a member acting in a role, or the system (jobs, webhooks) when null. */
export type AuditActor = { userId: string; role: string } | null;

export interface AuditEntry {
  orgId: string;
  actor: AuditActor;
  /** `<entity>.<verb>` in lower case, e.g. `resident.updated`, `refund.approved`. */
  action: string;
  entity: { type: string; id: string };
  propertyId?: string | null;
  /** Why, when the rule asks for one (refunds, overrides, corrections). */
  reason?: string | null;
  before?: unknown;
  after?: unknown;
  /** Defaults to the current request's id; jobs pass their own correlation id. */
  requestId?: string | null;
}

const systemAudit = new AsyncLocalStorage<true>();

/**
 * Runs `fn` with every audit row written inside it (jobs it runs included) recorded by the
 * system (a null actor). Only the demo seeds use it: they drive the real services as the demo
 * owner, but the demo organisation's audit rows are the system's (spec identity AC20).
 */
export function auditAsSystem<T>(fn: () => Promise<T>): Promise<T> {
  return systemAudit.run(true, fn);
}

const ACTION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/**
 * Write one audit row inside the caller's `withTenant` transaction (N7, invariant 6), so the
 * row commits or rolls back with the change it records. Before/after snapshots pass through
 * `redact()`. RLS rejects a row for any organisation other than the transaction's.
 */
export async function recordAudit(tx: Transaction, entry: AuditEntry): Promise<void> {
  if (!ACTION.test(entry.action)) throw new Error("audit entry: action must be entity.verb");
  if (!entry.entity.type || !entry.entity.id) {
    throw new Error("audit entry: entity type and id are required");
  }
  const before = entry.before === undefined ? null : JSON.stringify(redact(entry.before));
  const after = entry.after === undefined ? null : JSON.stringify(redact(entry.after));
  const system = systemAudit.getStore() === true;
  const requestId = entry.requestId ?? (await currentRequestId());
  // Only the columns app_rw may insert (migration 0005): the database assigns id, created_at.
  await tx.execute(sql`
    insert into audit_log (org_id, actor_user_id, actor_role, action, entity_type, entity_id,
                           property_id, reason, before, after, request_id)
    values (${entry.orgId}, ${system ? null : (entry.actor?.userId ?? null)}, ${system ? null : (entry.actor?.role ?? null)},
            ${entry.action}, ${entry.entity.type}, ${entry.entity.id},
            ${entry.propertyId ?? null}, ${entry.reason ?? null},
            ${before}::jsonb, ${after}::jsonb, ${requestId})`);
}
