/**
 * Class names shared by form fields. A plain module on purpose: server pages build class
 * strings from these, and a value imported from a "use client" file reaches a server component
 * as a reference, not as the string (the occupancy filters lost their styling that way).
 */
export const FIELD_CLASS =
  "h-11 w-full rounded-xl border border-input bg-card px-3.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-invalid:border-destructive";

/**
 * A submit button in a row of labelled fields that align at the top (`sm:items-start`): pushed
 * down by the label's height (13px) and its gap (8px), so it sits level with the inputs whether
 * or not a field shows a hint or an error under it.
 */
export const INLINE_SUBMIT_CLASS = "sm:mt-[21px]";
