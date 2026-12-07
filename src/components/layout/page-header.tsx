import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The top of a management page: the title (the page's h1), a one-line subtitle, actions at the right. */
export function PageHeader({
  title,
  subtitle,
  actions,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between sm:gap-6",
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-2">
        <h1 className="font-heading text-3xl font-semibold md:text-4xl">{title}</h1>
        {subtitle ? (
          <p className="max-w-[60ch] text-base text-muted-foreground">{subtitle}</p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
