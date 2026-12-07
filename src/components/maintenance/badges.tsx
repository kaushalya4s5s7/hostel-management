import {
  TICKET_PRIORITY_LABELS,
  TICKET_STATUS_LABELS,
  type TicketPriority,
  type TicketStatus,
} from "@/lib/maintenance";
import { Badge } from "@/components/ui/badge";

const PRIORITY_VARIANT = {
  low: "outline",
  normal: "secondary",
  high: "default",
  emergency: "destructive",
} as const;

/** Priority as a text label, never colour alone (N13). */
export function PriorityBadge({ priority }: { priority: TicketPriority }) {
  return <Badge variant={PRIORITY_VARIANT[priority]}>{TICKET_PRIORITY_LABELS[priority]}</Badge>;
}

/** Status as a text label. */
export function StatusBadge({ status }: { status: TicketStatus }) {
  return (
    <Badge variant={status === "closed" ? "outline" : "secondary"}>
      {TICKET_STATUS_LABELS[status]}
    </Badge>
  );
}
