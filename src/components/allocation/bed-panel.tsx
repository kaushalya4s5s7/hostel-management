import { SelectField } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { formatInstant } from "@/lib/dates";
import type { Result } from "@/server/errors";
import { AssignForm } from "./assign-form";
import { CancelAllocation } from "./cancel-allocation";
import { CheckIn } from "./check-in";
import { HoldForm } from "./hold-form";
import { Transfer } from "./transfer";
import type { VacantBed } from "./types";

/** The part of a stay the panel acts on (see `StayView`). */
export interface PanelStay {
  id: string;
  phase: "hold" | "expected" | "checked_in";
  status: "active" | "ended" | "cancelled" | "expired";
  propertyName: string;
  roomNumber: string;
  bedCode: string;
  startDate: string;
  holdExpiresAt: Date | null;
  monthlyRatePaise: number | null;
}

type Submit<T> = (input: Record<string, unknown>) => Promise<Result<T>>;

/**
 * The "Bed" panel of a resident's page (F3, F6): the live hold or expected arrival with its
 * actions, then a property choice and the forms to hold or assign one of its vacant beds. Shown
 * only to roles with `allocation.manage`; the property choice is a plain GET form, so the page
 * reads the vacant beds of that property on the server.
 */
export function BedPanel({
  orgSlug,
  residentId,
  properties,
  propertyId,
  vacantBeds,
  today,
  current,
  canCheckIn,
  canBackdate,
  idVerified,
  rulesAcceptedOn,
  actions,
}: {
  orgSlug: string;
  residentId: string;
  properties: readonly { id: string; name: string }[];
  propertyId: string | null;
  vacantBeds: readonly VacantBed[];
  today: string;
  /** Live holds and arrivals first; what can be cancelled or acted on. */
  current: readonly PanelStay[];
  /** `allocation.checkin` (owner, admin, warden) and `stay.backdate` (owner, admin). */
  canCheckIn: boolean;
  canBackdate: boolean;
  idVerified: boolean;
  rulesAcceptedOn: string | null;
  actions: {
    checkIn: Submit<{ stayId: string }>;
    transfer: Submit<{ stayId: string }>;
    hold: Submit<{ stayId: string; existing: boolean }>;
    assign: Submit<{ stayId: string }>;
    cancel: Submit<{ stayId: string }>;
  };
}) {
  return (
    <section aria-labelledby="bed" className="mt-8">
      <h2 id="bed" className="font-heading text-xl font-semibold">
        Bed
      </h2>
      {current.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-3">
          {current.map((stay) => (
            <li key={stay.id} className="rounded-lg border bg-card p-4 text-sm">
              <p className="font-medium">
                {stay.phase === "hold"
                  ? "On hold"
                  : stay.phase === "expected"
                    ? "Expected arrival"
                    : "Current bed"}
                : {stay.propertyName}, room {stay.roomNumber}, bed {stay.bedCode}
              </p>
              <p className="text-muted-foreground">
                {stay.phase === "checked_in" ? "Since" : "From"} {stay.startDate}
                {stay.phase === "hold" && stay.holdExpiresAt
                  ? `, hold ends ${formatInstant(stay.holdExpiresAt)}`
                  : ""}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {stay.phase === "expected" && canCheckIn ? (
                  <CheckIn
                    orgSlug={orgSlug}
                    stayId={stay.id}
                    today={today}
                    canBackdate={canBackdate}
                    idVerified={idVerified}
                    rulesAcceptedOn={rulesAcceptedOn}
                    submit={actions.checkIn}
                  />
                ) : null}
                {stay.phase === "checked_in" && stay.monthlyRatePaise !== null ? (
                  <Transfer
                    key={`${stay.id}-${propertyId ?? "none"}`}
                    orgSlug={orgSlug}
                    stayId={stay.id}
                    currentRatePaise={stay.monthlyRatePaise}
                    beds={vacantBeds}
                    propertyChosen={propertyId !== null}
                    today={today}
                    canBackdate={canBackdate}
                    submit={actions.transfer}
                  />
                ) : null}
                {stay.phase === "hold" || stay.phase === "expected" ? (
                  <CancelAllocation
                    orgSlug={orgSlug}
                    stayId={stay.id}
                    what={stay.phase === "hold" ? "hold" : "arrival"}
                    submit={actions.cancel}
                  />
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <form method="get" className="mt-4 flex flex-wrap items-end gap-3">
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
        <div className="mt-4 grid gap-8 md:grid-cols-2">
          <div key={`hold-${propertyId}`}>
            <h3 className="mb-3 font-medium">Hold a bed</h3>
            <HoldForm
              orgSlug={orgSlug}
              residentId={residentId}
              beds={vacantBeds.map((bed) => ({
                id: bed.id,
                label: `Room ${bed.roomNumber}, bed ${bed.bedCode}`,
              }))}
              today={today}
              submit={actions.hold}
            />
          </div>
          <div key={`assign-${propertyId}`}>
            <h3 className="mb-3 font-medium">Assign a bed</h3>
            <AssignForm
              orgSlug={orgSlug}
              residentId={residentId}
              beds={vacantBeds}
              today={today}
              submit={actions.assign}
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}
