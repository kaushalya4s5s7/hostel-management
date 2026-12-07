import "server-only";
import { and, eq } from "drizzle-orm";
import { propertyDate } from "@/lib/dates";
import { memberships, membershipProperties } from "../../db/schema";
import type { Transaction } from "../../db/tenant";
import { env } from "../../env";
import { authorize, inPropertyScope, type AuthzCtx } from "../../identity/authorize";
import type { Permission } from "../../identity/permissions";
import { CATALOGUE, type ReportName } from "./catalogue";

export type ExportFormat = "csv" | "xlsx" | "pdf";

export const FORMAT_TYPES: Record<ExportFormat, { ext: string; contentType: string }> = {
  csv: { ext: "csv", contentType: "text/csv; charset=utf-8" },
  xlsx: {
    ext: "xlsx",
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
  pdf: { ext: "pdf", contentType: "application/pdf" },
};

export interface ExportLimits {
  EXPORT_MAX_ROWS: number;
  EXPORT_PDF_MAX_ROWS: number;
  EXPORT_KEEP_DAYS: number;
}

export function limitsOf(override?: Partial<ExportLimits>): ExportLimits {
  return {
    EXPORT_MAX_ROWS: override?.EXPORT_MAX_ROWS ?? env().EXPORT_MAX_ROWS,
    EXPORT_PDF_MAX_ROWS: override?.EXPORT_PDF_MAX_ROWS ?? env().EXPORT_PDF_MAX_ROWS,
    EXPORT_KEEP_DAYS: override?.EXPORT_KEEP_DAYS ?? env().EXPORT_KEEP_DAYS,
  };
}

/** The property scope a file covers, kept in the export's filters: `all` or the property ids. */
export type StoredScope = "all" | string[];

export function scopeOf(ctx: AuthzCtx, propertyId: string | undefined): StoredScope {
  if (propertyId) return [propertyId];
  return ctx.propertyScope === "all" ? "all" : [...ctx.propertyScope];
}

/** Whether a member's scope covers everything a file was made for. */
export function scopeCovers(ctx: AuthzCtx, stored: StoredScope): boolean {
  if (stored === "all") return ctx.propertyScope === "all";
  return stored.every((id) => inPropertyScope(ctx.propertyScope, id));
}

/** Whether `ctx` holds `report.export` and the report's own permissions. */
export function mayExport(ctx: AuthzCtx, report: ReportName): boolean {
  const needed: Permission[] = ["report.export", ...CATALOGUE[report].permissions];
  try {
    for (const permission of needed) authorize(ctx, permission);
    return true;
  } catch {
    return false;
  }
}

/** The file name a download carries: `<report>-<yyyy-mm-dd>.<ext>`. */
export function fileNameOf(report: ReportName, format: ExportFormat, asOf: Date): string {
  return `${report}-${propertyDate(asOf)}.${FORMAT_TYPES[format].ext}`;
}

/**
 * The requester's context as it is now (for the job): their active membership's role and scope
 * in the organisation, or null when they left or were revoked.
 */
export async function currentContextOf(
  tx: Transaction,
  orgId: string,
  userId: string,
): Promise<AuthzCtx | null> {
  const [member] = await tx
    .select()
    .from(memberships)
    .where(
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, userId),
        eq(memberships.status, "active"),
      ),
    );
  if (!member) return null;
  const scope = member.allProperties
    ? ("all" as const)
    : (
        await tx
          .select({ propertyId: membershipProperties.propertyId })
          .from(membershipProperties)
          .where(eq(membershipProperties.membershipId, member.id))
      ).map((row) => row.propertyId);
  return { userId, orgId, role: member.role, membershipId: member.id, propertyScope: scope };
}
