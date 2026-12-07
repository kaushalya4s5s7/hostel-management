import type { Metadata } from "next";
import { BedStateBadge } from "@/components/bed-state-badge";
import { BedConditionControl } from "@/components/inventory/bed-condition";
import {
  AddBedsForm,
  ArchiveBed,
  CreateRoomForm,
  RateForm,
  RoomTypeForm,
} from "@/components/inventory/rooms-forms";
import { PropertyHeader } from "@/components/inventory/property-header";
import { propertyDate } from "@/lib/dates";
import { systemClock } from "@/server/adapters/clock";
import { formatPaise } from "@/lib/money";
import { getPageCtx, roleAllows } from "@/server/identity";
import {
  getProperty,
  listRooms,
  listRoomTypes,
  listStructure,
  maxBedsPerRoomSetting,
} from "@/server/inventory";
import {
  addBedsAction,
  archiveBedAction,
  createRoomAction,
  setBedConditionAction,
  setRateCardAction,
  upsertRoomTypeAction,
} from "../../actions";
import { orNotFound } from "../../page-guard";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/properties/[propertyId]/rooms">): Promise<Metadata> {
  const { orgSlug, propertyId } = await params;
  const ctx = await getPageCtx(orgSlug);
  const property = await orNotFound(getProperty(ctx, { propertyId }));
  return { title: `Rooms · ${property.name}` };
}

const dateFormat = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "UTC" });
const asDate = (day: string) => dateFormat.format(new Date(`${day}T00:00:00Z`));

/**
 * Room types with their current rate and rate history, and the rooms with their beds (AC6,
 * AC7). Editable with `inventory.manage` on an active property; read-only otherwise.
 */
export default async function RoomsPage({
  params,
}: PageProps<"/o/[orgSlug]/properties/[propertyId]/rooms">) {
  const { orgSlug, propertyId } = await params;
  const ctx = await getPageCtx(orgSlug);
  const property = await orNotFound(getProperty(ctx, { propertyId }));
  const [roomTypes, rooms, structure] = await Promise.all([
    orNotFound(listRoomTypes(ctx, { propertyId })),
    orNotFound(listRooms(ctx, { propertyId })),
    orNotFound(listStructure(ctx, { propertyId })),
  ]);
  const editable = roleAllows(ctx.role, "inventory.manage") && property.status === "active";
  const canSetCondition =
    roleAllows(ctx.role, "inventory.condition") && property.status === "active";
  const today = propertyDate(systemClock.now(), property.timezone);
  const maxBeds = maxBedsPerRoomSetting();

  return (
    <div className="max-w-4xl">
      <PropertyHeader orgSlug={ctx.orgSlug} property={property} current="rooms" />

      <section aria-labelledby="types-heading" className="mt-8">
        <h2 id="types-heading" className="font-heading text-xl font-semibold">
          Room types and rates
        </h2>
        {roomTypes.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No room types yet.</p>
        ) : null}
        <ul className="mt-4 flex flex-col gap-6">
          {roomTypes.map((type) => (
            <li key={type.id} className="rounded-lg border p-4">
              <h3 className="font-semibold">{type.name}</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {type.currentRate
                  ? `Now ${formatPaise(type.currentRate.monthlyPaise)} a month, deposit ${formatPaise(type.currentRate.depositPaise)} (from ${asDate(type.currentRate.effectiveFrom)}).`
                  : "No rate yet."}
              </p>
              {type.rates.length > 0 ? (
                <table className="mt-3 w-full text-left text-sm">
                  <caption className="sr-only">Rate history of {type.name}</caption>
                  <thead className="border-b text-muted-foreground">
                    <tr>
                      <th scope="col" className="py-1 pr-4 font-medium">
                        From
                      </th>
                      <th scope="col" className="py-1 pr-4 text-right font-medium">
                        Monthly rent
                      </th>
                      <th scope="col" className="py-1 text-right font-medium">
                        Deposit
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {type.rates.map((rate) => (
                      <tr key={rate.id} className="border-b">
                        <td className="py-1 pr-4">{asDate(rate.effectiveFrom)}</td>
                        <td className="py-1 pr-4 text-right tabular-nums">
                          {formatPaise(rate.monthlyPaise)}
                        </td>
                        <td className="py-1 text-right tabular-nums">
                          {formatPaise(rate.depositPaise)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
              {editable ? (
                <div className="mt-4 flex flex-col gap-4">
                  <RoomTypeForm
                    orgSlug={ctx.orgSlug}
                    propertyId={propertyId}
                    roomType={type}
                    maxCapacity={maxBeds}
                    readOnly={false}
                    submit={upsertRoomTypeAction}
                  />
                  <RateForm
                    orgSlug={ctx.orgSlug}
                    propertyId={propertyId}
                    roomTypeId={type.id}
                    roomTypeName={type.name}
                    today={today}
                    submit={setRateCardAction}
                  />
                </div>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">
                  {type.capacity} beds
                  {type.amenities.length > 0 ? `, ${type.amenities.join(", ")}` : ""}.
                </p>
              )}
            </li>
          ))}
        </ul>
        {editable ? (
          <div className="mt-6">
            <h3 className="mb-2 font-semibold">Add a room type</h3>
            <RoomTypeForm
              orgSlug={ctx.orgSlug}
              propertyId={propertyId}
              maxCapacity={maxBeds}
              readOnly={false}
              submit={upsertRoomTypeAction}
            />
          </div>
        ) : null}
      </section>

      <section aria-labelledby="rooms-heading" className="mt-12">
        <h2 id="rooms-heading" className="font-heading text-xl font-semibold">
          Rooms
        </h2>
        {rooms.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No rooms yet.</p>
        ) : null}
        <ul className="mt-4 flex flex-col gap-4">
          {rooms.map((room) => (
            <li key={room.id} className="rounded-lg border p-4">
              <h3 className="font-semibold">
                Room {room.number}
                {room.accessible ? (
                  <span className="ml-2 text-sm font-normal">Accessible</span>
                ) : null}
              </h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {room.roomTypeName}
                {room.blockName ? `, block ${room.blockName}` : ""}
                {room.floorLabel ? `, floor ${room.floorLabel}` : ""}. {room.beds.length} of{" "}
                {room.capacity} beds
                {room.beds.length > room.capacity
                  ? ` (${room.beds.length - room.capacity} over capacity)`
                  : ""}
                .
              </p>
              <ul className="mt-3 flex flex-col gap-2">
                {room.beds.map((bed) => (
                  <li key={bed.id} className="flex flex-wrap items-center gap-3 text-sm">
                    <span className="font-medium">{bed.code}</span>
                    <BedStateBadge state={bed.state} />
                    {canSetCondition ? (
                      <BedConditionControl
                        orgSlug={ctx.orgSlug}
                        bed={bed}
                        submit={setBedConditionAction}
                      />
                    ) : null}
                    {editable ? (
                      <ArchiveBed orgSlug={ctx.orgSlug} bed={bed} submit={archiveBedAction} />
                    ) : null}
                  </li>
                ))}
              </ul>
              {editable ? (
                <div className="mt-3">
                  <AddBedsForm
                    orgSlug={ctx.orgSlug}
                    propertyId={propertyId}
                    room={{
                      id: room.id,
                      number: room.number,
                      bedCodes: room.beds.map((bed) => bed.code),
                      capacity: room.capacity,
                    }}
                    submit={addBedsAction}
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        {editable ? (
          <div className="mt-6">
            <h3 className="mb-2 font-semibold">Add a room</h3>
            <CreateRoomForm
              orgSlug={ctx.orgSlug}
              propertyId={propertyId}
              roomTypes={roomTypes.map((type) => ({
                id: type.id,
                label: type.name,
                capacity: type.capacity,
              }))}
              blocks={structure.blocks.map((block) => ({ id: block.id, label: block.name }))}
              floors={structure.floors.map((floor) => ({ id: floor.id, label: floor.label }))}
              submit={createRoomAction}
            />
          </div>
        ) : null}
      </section>
    </div>
  );
}
