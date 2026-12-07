import type { Metadata } from "next";
import { BlockForm, FloorForm } from "@/components/inventory/structure-forms";
import { PropertyHeader } from "@/components/inventory/property-header";
import { getPageCtx, roleAllows } from "@/server/identity";
import { getProperty, listStructure } from "@/server/inventory";
import { upsertBlockAction, upsertFloorAction } from "../../actions";
import { orNotFound } from "../../page-guard";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/properties/[propertyId]/structure">): Promise<Metadata> {
  const { orgSlug, propertyId } = await params;
  const ctx = await getPageCtx(orgSlug);
  const property = await orNotFound(getProperty(ctx, { propertyId }));
  return { title: `Structure · ${property.name}` };
}

/** Blocks and floors of a property (AC4); both optional. Editable with `inventory.manage`. */
export default async function StructurePage({
  params,
}: PageProps<"/o/[orgSlug]/properties/[propertyId]/structure">) {
  const { orgSlug, propertyId } = await params;
  const ctx = await getPageCtx(orgSlug);
  const property = await orNotFound(getProperty(ctx, { propertyId }));
  const structure = await orNotFound(listStructure(ctx, { propertyId }));
  const readOnly = !roleAllows(ctx.role, "inventory.manage") || property.status === "archived";

  return (
    <div className="max-w-3xl">
      <PropertyHeader orgSlug={ctx.orgSlug} property={property} current="structure" />
      <p className="mt-6 text-muted-foreground">
        Blocks and floors are optional: a small PG can have neither. Rooms can be placed on them.
      </p>

      <section aria-labelledby="blocks-heading" className="mt-8">
        <h2 id="blocks-heading" className="font-heading text-xl font-semibold">
          Blocks
        </h2>
        {structure.blocks.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No blocks yet.</p>
        ) : null}
        <ul className="mt-3 flex flex-col gap-3">
          {structure.blocks.map((block) => (
            <li key={block.id}>
              <BlockForm
                orgSlug={ctx.orgSlug}
                propertyId={propertyId}
                block={block}
                readOnly={readOnly}
                submit={upsertBlockAction}
              />
            </li>
          ))}
        </ul>
        {readOnly ? null : (
          <div className="mt-4">
            <BlockForm
              orgSlug={ctx.orgSlug}
              propertyId={propertyId}
              readOnly={false}
              submit={upsertBlockAction}
            />
          </div>
        )}
      </section>

      <section aria-labelledby="floors-heading" className="mt-10">
        <h2 id="floors-heading" className="font-heading text-xl font-semibold">
          Floors
        </h2>
        {structure.floors.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No floors yet.</p>
        ) : null}
        <ul className="mt-3 flex flex-col gap-3">
          {structure.floors.map((floor) => (
            <li key={floor.id}>
              <FloorForm
                orgSlug={ctx.orgSlug}
                propertyId={propertyId}
                floor={floor}
                readOnly={readOnly}
                submit={upsertFloorAction}
              />
            </li>
          ))}
        </ul>
        {readOnly ? null : (
          <div className="mt-4">
            <FloorForm
              orgSlug={ctx.orgSlug}
              propertyId={propertyId}
              readOnly={false}
              submit={upsertFloorAction}
            />
          </div>
        )}
      </section>
    </div>
  );
}
