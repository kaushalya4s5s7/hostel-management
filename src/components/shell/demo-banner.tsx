import { FlaskConical } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * "Demo data" (ADR-017, F16.2, AC18): on every page of the demo organisation, in the management
 * shell and the resident portal. The organisation is shared by every visitor and reset by the
 * seed, so nothing entered here is private or kept.
 */
export function DemoBanner({ className }: { className?: string }) {
  return (
    <div
      role="note"
      className={cn(
        "flex items-start gap-2 border-reserved/30 bg-reserved-surface px-4 py-2 text-sm text-reserved",
        className,
      )}
    >
      <FlaskConical aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <p>
        <strong className="font-semibold">Demo data.</strong> A sample organisation every visitor
        shares; it is reset from time to time. Don&apos;t enter real personal details.
      </p>
    </div>
  );
}
