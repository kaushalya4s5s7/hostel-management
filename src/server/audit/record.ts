import "server-only";
import { redact } from "@/lib/redact";
import { auditLog } from "../db/schema";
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
  await tx.insert(auditLog).values({
    orgId: entry.orgId,
    actorUserId: entry.actor?.userId ?? null,
    actorRole: entry.actor?.role ?? null,
    action: entry.action,
    entityType: entry.entity.type,
    entityId: entry.entity.id,
    propertyId: entry.propertyId ?? null,
    reason: entry.reason ?? null,
    before: entry.before === undefined ? null : redact(entry.before),
    after: entry.after === undefined ? null : redact(entry.after),
    requestId: entry.requestId ?? (await currentRequestId()),
  });
}
