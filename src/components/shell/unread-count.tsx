/**
 * The unread count next to "Inbox" (spec F13.2): "99+" above 99, with the full meaning for
 * screen readers ("3 unread"). Nothing at zero.
 */
export function UnreadCount({ count }: { count: number }) {
  if (count <= 0) return null;
  const shown = count > 99 ? "99+" : String(count);
  return (
    <span className="ml-auto inline-flex min-w-6 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground tabular-nums">
      <span aria-hidden="true">{shown}</span>
      <span className="sr-only">{count > 99 ? "more than 99 unread" : `${count} unread`}</span>
    </span>
  );
}
