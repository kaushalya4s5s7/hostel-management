import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** An empty list: a mint icon, a heading, one sentence and (optionally) the action that fills it. */
export function EmptyState({
  icon,
  title,
  children,
  action,
  headingLevel = 2,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  headingLevel?: 2 | 3;
  className?: string;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <div
      className={cn(
        "flex flex-col items-start gap-3 rounded-panel border bg-card p-8 sm:items-center sm:text-center",
        className,
      )}
    >
      {icon ? (
        <span
          aria-hidden="true"
          className="flex size-12 items-center justify-center rounded-full bg-accent text-accent-foreground [&_svg]:size-5"
        >
          {icon}
        </span>
      ) : null}
      <Heading className="font-heading text-xl font-semibold">{title}</Heading>
      {children ? <p className="max-w-[48ch] text-muted-foreground">{children}</p> : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
