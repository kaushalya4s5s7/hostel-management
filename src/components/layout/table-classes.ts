/**
 * The table style of the management pages: a 20px rounded panel, hairline rows, 13px muted
 * sentence-case headers, a quiet hover tint, numbers right aligned (`numeric`). Spread the classes
 * onto plain elements: `<div className={tableClasses.panel}><table className={tableClasses.table}>`.
 */
export const tableClasses = {
  /**
   * The rounded panel; scrolls sideways inside itself on a narrow screen. `relative` makes it the
   * containing block of the absolutely positioned screen-reader text in its cells: without it
   * that text escapes the clip and the whole page scrolls sideways on a phone.
   */
  panel: "relative overflow-x-auto rounded-panel border bg-card",
  table: "w-full border-collapse text-left text-sm",
  head: "border-b",
  th: "px-5 py-3 text-[13px] font-normal text-muted-foreground",
  row: "border-b last:border-b-0 hover:bg-muted/50",
  cell: "px-5 py-3.5 align-middle",
  /** Add to `th` and `cell` for a number column. */
  numeric: "text-right tabular-nums",
} as const;
