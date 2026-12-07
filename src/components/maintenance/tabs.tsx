import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

export type MaintenanceTab = "queue" | "mine" | "tasks";

/** The Maintenance section's views: the queue, "My work" and (triage roles) the tasks. */
export function MaintenanceTabs({
  base,
  current,
  showQueue,
  showTasks,
}: {
  base: string;
  current: MaintenanceTab;
  showQueue: boolean;
  showTasks: boolean;
}) {
  const tabs: { id: MaintenanceTab; label: string; href: string }[] = [
    ...(showQueue ? [{ id: "queue" as const, label: "Queue", href: base }] : []),
    { id: "mine", label: "My work", href: `${base}?view=mine` },
    ...(showTasks ? [{ id: "tasks" as const, label: "Tasks", href: `${base}/tasks` }] : []),
  ];
  if (tabs.length < 2) return null;
  return (
    <nav aria-label="Views" className="mt-6 flex flex-wrap gap-2">
      {tabs.map((tab) => (
        <Link
          key={tab.id}
          href={tab.href}
          aria-current={tab.id === current ? "page" : undefined}
          className={buttonVariants({ variant: tab.id === current ? "secondary" : "ghost" })}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
