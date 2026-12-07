import type { Metadata } from "next";
import Link from "next/link";
import { ZodError } from "zod";
import { BedStateBadge, bedStateLabel } from "@/components/bed-state-badge";
import { BedConditionControl } from "@/components/inventory/bed-condition";
import { FIELD_CLASS } from "@/components/inventory/field-class";
import { PropertyHeader } from "@/components/inventory/property-header";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { BED_STATES, type BedState } from "@/lib/bed-state";
import { getPageCtx, roleAllows } from "@/server/identity";
import { boardFor, getProperty, type Board } from "@/server/inventory";
import { setBedConditionAction } from "../actions";
import { orNotFound } from "../page-guard";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/properties/[propertyId]">): Promise<Metadata> {
  const { orgSlug, propertyId } = await params;
  const ctx = await getPageCtx(orgSlug);
  const property = await orNotFound(getProperty(ctx, { propertyId }));
  return { title: `Occupancy · ${property.name}` };
}

function text(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/**
 * The occupancy board of one property (AC9): beds grouped block → floor → room, each with its
 * state as label + colour + icon, filters in the URL (state, block, floor: a plain GET form),
 * and a summary that is computed from the beds shown. One column per room at 320 px.
 */
export default async function BoardPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/properties/[propertyId]">) {
  const { orgSlug, propertyId } = await params;
  const query = await searchParams;
  const ctx = await getPageCtx(orgSlug);
  const property = await orNotFound(getProperty(ctx, { propertyId }));
  const filters = {
    state: text(query.state),
    blockId: text(query.block),
    floorId: text(query.floor),
  };

  let board: Board | null = null;
  let invalid: string | null = null;
  try {
    board = await orNotFound(
      boardFor(ctx, { propertyId, ...filters } as Parameters<typeof boardFor>[1]),
    );
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    invalid = "One of the filters isn't valid. Clear the filters and choose again.";
  }
  const base = `/o/${ctx.orgSlug}/properties/${propertyId}`;
  const canSetCondition =
    roleAllows(ctx.role, "inventory.condition") && property.status === "active";

  return (
    <div className="max-w-6xl">
      <PropertyHeader orgSlug={ctx.orgSlug} property={property} current="board" />

      <form
        method="get"
        action={base}
        className="mt-6 flex flex-wrap items-end gap-3"
        aria-label="Filters"
      >
        <div className="flex flex-col gap-2">
          <Label htmlFor="filter-state">State</Label>
          <select
            id="filter-state"
            name="state"
            defaultValue={filters.state ?? ""}
            className={`${FIELD_CLASS} w-44`}
          >
            <option value="">All states</option>
            {BED_STATES.map((state) => (
              <option key={state} value={state}>
                {bedStateLabel(state)}
              </option>
            ))}
          </select>
        </div>
        {board && board.options.blocks.length > 0 ? (
          <div className="flex flex-col gap-2">
            <Label htmlFor="filter-block">Block</Label>
            <select
              id="filter-block"
              name="block"
              defaultValue={filters.blockId ?? ""}
              className={`${FIELD_CLASS} w-44`}
            >
              <option value="">All blocks</option>
              {board.options.blocks.map((block) => (
                <option key={block.id} value={block.id}>
                  {block.name}
                </option>
              ))}
              <option value="none">No block</option>
            </select>
          </div>
        ) : null}
        {board && board.options.floors.length > 0 ? (
          <div className="flex flex-col gap-2">
            <Label htmlFor="filter-floor">Floor</Label>
            <select
              id="filter-floor"
              name="floor"
              defaultValue={filters.floorId ?? ""}
              className={`${FIELD_CLASS} w-44`}
            >
              <option value="">All floors</option>
              {board.options.floors.map((floor) => (
                <option key={floor.id} value={floor.id}>
                  {floor.label}
                </option>
              ))}
              <option value="none">No floor</option>
            </select>
          </div>
        ) : null}
        <Button type="submit" variant="outline">
          Apply filters
        </Button>
        <Link href={base} className={LINK_CLASS}>
          Clear filters
        </Link>
      </form>

      {invalid || !board ? (
        <p role="alert" className="mt-8 text-sm text-destructive">
          {invalid}
        </p>
      ) : (
        <>
          <Summary board={board} />
          {board.blocks.length === 0 ? (
            <p className="mt-8 text-muted-foreground">
              No beds match.{" "}
              {roleAllows(ctx.role, "inventory.manage") ? (
                <Link href={`${base}/rooms`} className={LINK_CLASS}>
                  Add rooms and beds
                </Link>
              ) : null}
            </p>
          ) : (
            <div className="mt-8 flex flex-col gap-8">
              {board.blocks.map((block) => (
                <section
                  key={block.blockId ?? "none"}
                  aria-label={block.name ? `Block ${block.name}` : "Rooms without a block"}
                >
                  {board.options.blocks.length > 0 ? (
                    <h2 className="font-heading text-xl font-semibold">
                      {block.name ? `Block ${block.name}` : "No block"}
                    </h2>
                  ) : null}
                  {block.floors.map((floor) => (
                    <div key={floor.floorId ?? "none"} className="mt-4">
                      {board.options.floors.length > 0 ? (
                        <h3 className="text-sm font-semibold text-muted-foreground">
                          {floor.label ? `Floor ${floor.label}` : "No floor"}
                        </h3>
                      ) : null}
                      <ul className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {floor.rooms.map((room) => (
                          <li key={room.id} className="rounded-lg border bg-card p-3">
                            <h4 className="font-semibold">
                              Room {room.number}
                              <span className="ml-2 text-xs font-normal text-muted-foreground">
                                {room.roomTypeName}
                                {room.accessible ? ", accessible" : ""}
                              </span>
                            </h4>
                            <ul className="mt-2 flex flex-col gap-2">
                              {room.beds.map((bed) => (
                                <li
                                  key={bed.id}
                                  className="flex flex-wrap items-center gap-2 text-sm"
                                >
                                  <span className="min-w-16 font-medium">{bed.code}</span>
                                  <BedStateBadge state={bed.state} />
                                  {canSetCondition ? (
                                    <BedConditionControl
                                      orgSlug={ctx.orgSlug}
                                      bed={bed}
                                      submit={setBedConditionAction}
                                    />
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Summary({ board }: { board: Board }) {
  const { summary } = board;
  return (
    <section aria-label="Summary" className="mt-8">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
        <div className="rounded-lg border bg-card p-3">
          <dt className="text-xs text-muted-foreground">Physical beds</dt>
          <dd className="font-heading text-2xl font-semibold tabular-nums">{summary.physical}</dd>
        </div>
        <div className="rounded-lg border bg-card p-3">
          <dt className="text-xs text-muted-foreground">Sellable beds</dt>
          <dd className="font-heading text-2xl font-semibold tabular-nums">{summary.sellable}</dd>
        </div>
        {BED_STATES.map((state: BedState) => (
          <div key={state} className="rounded-lg border bg-card p-3">
            <dt>
              <BedStateBadge state={state} />
            </dt>
            <dd className="mt-1 font-heading text-2xl font-semibold tabular-nums">
              {summary.byState[state]}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
