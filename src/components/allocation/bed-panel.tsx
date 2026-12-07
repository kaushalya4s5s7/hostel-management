import { SelectField } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import type { Result } from "@/server/errors";
import { HoldForm } from "./hold-form";

export interface VacantBed {
  id: string;
  label: string;
}

/**
 * The "Bed" panel of a resident's page (F3, F6): choose a property, then act on one of its
 * vacant beds. Shown only to roles with `allocation.manage`; the property choice is a plain GET
 * form, so the page reads the vacant beds of that property on the server.
 */
export function BedPanel({
  orgSlug,
  residentId,
  properties,
  propertyId,
  vacantBeds,
  today,
  actions,
}: {
  orgSlug: string;
  residentId: string;
  properties: readonly { id: string; name: string }[];
  propertyId: string | null;
  vacantBeds: readonly VacantBed[];
  today: string;
  actions: {
    hold: (
      input: Record<string, unknown>,
    ) => Promise<Result<{ stayId: string; existing: boolean }>>;
  };
}) {
  return (
    <section aria-labelledby="bed" className="mt-8">
      <h2 id="bed" className="font-heading text-xl font-semibold">
        Bed
      </h2>
      <form method="get" className="mt-3 flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1">
          <SelectField
            label="Property"
            name="bedProperty"
            defaultValue={propertyId ?? ""}
            placeholder="Choose a property"
            options={properties.map((p) => ({ value: p.id, label: p.name }))}
          />
        </div>
        <Button type="submit" variant="secondary">
          Show vacant beds
        </Button>
      </form>
      {propertyId ? (
        <div className="mt-4 max-w-md">
          <HoldForm
            key={propertyId}
            orgSlug={orgSlug}
            residentId={residentId}
            beds={vacantBeds}
            today={today}
            submit={actions.hold}
          />
        </div>
      ) : null}
    </section>
  );
}
