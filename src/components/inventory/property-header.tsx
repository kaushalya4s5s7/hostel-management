import Link from "next/link";
import { Badge } from "@/components/ui/badge";

export type PropertyTab = "board" | "rooms" | "structure" | "settings";

const TABS: readonly { id: PropertyTab; label: string; path: string }[] = [
  { id: "board", label: "Occupancy", path: "" },
  { id: "rooms", label: "Rooms", path: "/rooms" },
  { id: "structure", label: "Structure", path: "/structure" },
  { id: "settings", label: "Settings", path: "/settings" },
];

/**
 * The top of every property page: name, code, status and the tabs between its pages. Tabs are
 * links (the current one is `aria-current="page"`), so they work without JavaScript.
 */
export function PropertyHeader({
  orgSlug,
  property,
  current,
}: {
  orgSlug: string;
  property: { id: string; name: string; code: string; status: "active" | "archived" };
  current: PropertyTab;
}) {
  const base = `/o/${orgSlug}/properties/${property.id}`;
  return (
    <header>
      <Link
        href={`/o/${orgSlug}/properties`}
        className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        All properties
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">{property.name}</h1>
        <span className="text-sm text-muted-foreground">{property.code}</span>
        {property.status === "archived" ? <Badge variant="outline">Archived</Badge> : null}
      </div>
      <nav aria-label="Property" className="mt-4 flex flex-wrap gap-1 border-b">
        {TABS.map((tab) => (
          <Link
            key={tab.id}
            href={`${base}${tab.path}`}
            aria-current={tab.id === current ? "page" : undefined}
            className="inline-flex min-h-11 items-center border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-foreground"
          >
            {tab.label}
          </Link>
        ))}
      </nav>
    </header>
  );
}
