import {
  Ban,
  CalendarClock,
  Circle,
  Sparkles,
  UserRound,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

/** What the bed board shows, derived and never stored (GLOSSARY: Bed state). */
export const BED_STATES = [
  "vacant",
  "reserved",
  "occupied",
  "cleaning",
  "maintenance",
  "blocked",
] as const;
export type BedState = (typeof BED_STATES)[number];

const STYLE: Record<BedState, { label: string; Icon: LucideIcon; className: string }> = {
  vacant: { label: "Vacant", Icon: Circle, className: "bg-vacant-surface text-vacant" },
  reserved: {
    label: "Reserved",
    Icon: CalendarClock,
    className: "bg-reserved-surface text-reserved",
  },
  occupied: { label: "Occupied", Icon: UserRound, className: "bg-occupied-surface text-occupied" },
  cleaning: { label: "Cleaning", Icon: Sparkles, className: "bg-cleaning-surface text-cleaning" },
  maintenance: {
    label: "Maintenance",
    Icon: Wrench,
    className: "bg-maintenance-surface text-maintenance",
  },
  blocked: { label: "Blocked", Icon: Ban, className: "bg-blocked-surface text-blocked" },
};

export function bedStateLabel(state: BedState): string {
  return STYLE[state].label;
}

/** Label + colour + icon, never colour alone (PRD §11, doc 05 §5.12). */
export function BedStateBadge({ state, className }: { state: BedState; className?: string }) {
  const { label, Icon, className: tone } = STYLE[state];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs font-medium",
        tone,
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      {label}
    </span>
  );
}
