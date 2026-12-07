import { Label } from "@/components/ui/label";
import type { ScopedProperty } from "@/server/reports";

export const SELECT_CLASS =
  "h-11 w-full min-w-0 rounded-xl border border-input bg-card px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 md:text-sm";

/** The property filter: a labelled select of the properties in scope, "All properties" first. */
export function PropertySelect({
  properties,
  value,
  id = "property",
}: {
  properties: readonly ScopedProperty[];
  value: string;
  id?: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>Property</Label>
      <select id={id} name="property" defaultValue={value} className={SELECT_CLASS}>
        <option value="">All properties</option>
        {properties.map((property) => (
          <option key={property.id} value={property.id}>
            {property.name} ({property.code})
          </option>
        ))}
      </select>
    </div>
  );
}
