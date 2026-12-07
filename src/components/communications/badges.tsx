import { DoorOpen, Mail, ShieldAlert, Wrench, Megaphone, Wallet } from "lucide-react";
import { NOTIFICATION_KIND_LABELS, type NotificationKind } from "@/lib/notifications";
import { Badge } from "@/components/ui/badge";

const KIND_ICON = {
  announcement: Megaphone,
  announcement_urgent: ShieldAlert,
  ticket_update: Wrench,
  dues_reminder: Mail,
  // payments
  payment: Wallet,
  checkout_update: DoorOpen,
} as const;

/** What a notification is, as an icon and a text label (never colour alone). */
export function KindBadge({ kind }: { kind: NotificationKind }) {
  const Icon = KIND_ICON[kind];
  return (
    <Badge variant={kind === "announcement_urgent" ? "destructive" : "secondary"}>
      <Icon aria-hidden="true" />
      {NOTIFICATION_KIND_LABELS[kind]}
    </Badge>
  );
}

/** The "Urgent" label of an announcement. */
export function UrgentBadge() {
  return (
    <Badge variant="destructive">
      <ShieldAlert aria-hidden="true" />
      Urgent
    </Badge>
  );
}

/** "Unread" in words, with weight on the row (never colour alone). */
export function UnreadMark() {
  return <Badge variant="default">Unread</Badge>;
}
