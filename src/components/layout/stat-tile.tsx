import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** One number on a 20px panel: a quiet label, the value in the heading face, an optional hint. */
export function StatTile({
  label,
  value,
  hint,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("rounded-panel border bg-card p-5", className)}>
      <p className="text-[13px] text-muted-foreground">{label}</p>
      <p className="mt-2 font-heading text-4xl leading-none font-semibold tracking-[-0.03em] text-primary tabular-nums">
        {value}
      </p>
      {hint ? <p className="mt-2 text-[13px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
