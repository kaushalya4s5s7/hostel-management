import Link from "next/link";
import { Inbox } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { formatInstant } from "@/lib/dates";
import { cn } from "@/lib/utils";
import type { InboxItem } from "@/server/communications";
import { KindBadge, UnreadMark } from "./badges";

/**
 * A page of the inbox: newest first, each row a link to the notification (which marks it read).
 * Unread is a text mark plus weight, never colour alone.
 */
export function InboxList({
  items,
  base,
  unreadOnly,
}: {
  items: readonly InboxItem[];
  /** `/o/<slug>/inbox` or `/portal/inbox`. */
  base: string;
  unreadOnly: boolean;
}) {
  if (items.length === 0) {
    return (
      <EmptyState icon={<Inbox />} title={unreadOnly ? "You're all caught up" : "Nothing here yet"}>
        {unreadOnly
          ? "There is nothing unread."
          : "Announcements and updates from your hostel appear here."}
      </EmptyState>
    );
  }
  return (
    <ul className="flex flex-col gap-3">
      {items.map((item) => (
        <li key={item.id}>
          <Link
            href={`${base}/${item.id}`}
            className="flex min-h-11 flex-col gap-2 rounded-panel border bg-card p-4 hover:bg-muted/50"
          >
            <span className="flex flex-wrap items-center gap-2">
              <KindBadge kind={item.kind} />
              {item.read ? null : <UnreadMark />}
            </span>
            <span className={cn("break-words", item.read ? "" : "font-semibold")}>
              {item.title}
            </span>
            <span className="text-sm text-muted-foreground">{formatInstant(item.createdAt)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
