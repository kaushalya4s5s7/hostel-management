/** Words for checkout and settlement (spec checkout-and-settlement), shared by pages and forms. */

export const NOTICE_STATUSES = ["active", "withdrawn", "completed"] as const;
export type NoticeStatus = (typeof NOTICE_STATUSES)[number];

export const NOTICE_STATUS_LABELS: Record<NoticeStatus, string> = {
  active: "Notice given",
  withdrawn: "Withdrawn",
  completed: "Moved out",
};

/** The sentence shown wherever a leave-early choice is made (spec F10.1). */
export function shortfallWarning(computedExitDate: string): string {
  return `Leaving before ${computedExitDate} may be charged for the shortfall.`;
}
