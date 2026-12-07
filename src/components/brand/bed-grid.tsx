import { useId } from "react";
import { cn } from "@/lib/utils";
import "./bed-grid.css";

const CELL = 7;
const GAP = 4;
const PITCH = CELL + GAP;

/** A small deterministic hash (mulberry32 step): the same seed always draws the same board. */
function random(seed: number, index: number): number {
  let t = (seed + index * 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/**
 * The signature motif: a field of small rounded squares like the occupancy board, with a
 * deterministic sprinkle of tinted ones. Decorative (`aria-hidden`), pure SVG, no request. Size it
 * with `className` (it fills its box from the top left); `className` sets the colour of the quiet
 * cells (`text-*`), `tintA` and `tintB` the two tints (`fill-*`).
 */
export function BedGrid({
  className,
  tintA = "fill-primary/50",
  tintB = "fill-primary",
  columns = 80,
  rows = 90,
  density = 0.035,
  seed = 7,
  animated = false,
}: {
  className?: string;
  tintA?: string;
  tintB?: string;
  columns?: number;
  rows?: number;
  /** Share of cells that are tinted. */
  density?: number;
  seed?: number;
  /** Fade the tinted cells in once, staggered. */
  animated?: boolean;
}) {
  const patternId = useId();
  const cells: { x: number; y: number; strong: boolean }[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const r = random(seed, row * columns + column);
      if (r < density) cells.push({ x: column * PITCH, y: row * PITCH, strong: r < density / 3 });
    }
  }
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className={cn(
        "pointer-events-none text-foreground/10",
        animated && "bed-grid-animated",
        className,
      )}
      width="100%"
      height="100%"
    >
      <defs>
        <pattern id={patternId} width={PITCH} height={PITCH} patternUnits="userSpaceOnUse">
          <rect width={CELL} height={CELL} rx={2} fill="currentColor" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${patternId})`} />
      <g>
        {cells.map((cell) => (
          <rect
            key={`${cell.x}-${cell.y}`}
            className={cn("bed-grid-cell", cell.strong ? tintB : tintA)}
            x={cell.x}
            y={cell.y}
            width={CELL}
            height={CELL}
            rx={2}
          />
        ))}
      </g>
    </svg>
  );
}
