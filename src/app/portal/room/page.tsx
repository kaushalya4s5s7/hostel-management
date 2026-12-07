import type { Metadata } from "next";
import { BedDouble } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { formatPaise } from "@/lib/money";
import { BILLING_CYCLE_LABELS, formatDay } from "@/lib/stays";
import {
  ownRoom,
  ownStayHistory,
  type OwnRoom,
  type OwnStayHistoryEntry,
} from "@/server/allocation";
import { AppError } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import { ownResidentId } from "@/server/residents";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "My room" };
}

const OUTCOME_LABELS: Record<OwnStayHistoryEntry["outcome"], string> = {
  current: "Current",
  transferred: "Transferred",
  ended: "Ended",
};

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="font-medium break-words">{children}</dd>
    </div>
  );
}

function sinceLabel(room: OwnRoom): string {
  if (room.phase === "expected") return `From ${formatDay(room.startDate)}`;
  return `Since ${formatDay(room.startDate)}`;
}

/**
 * My room (F15.1 room details): the bed, room and property, the stay's agreed terms (the
 * snapshot taken at check-in) and the resident's own stay history. Never another resident's
 * name, phone or bed. A former resident sees their last stay, read-only.
 */
export default async function PortalRoomPage() {
  const ctx = await getPortalCtx();
  const data = await ownResidentId(ctx)
    .then(async (residentId) => ({
      room: await ownRoom(ctx, { residentId }),
      history: await ownStayHistory(ctx, { residentId }),
    }))
    .catch((error: unknown) => {
      if (error instanceof AppError && error.code === "NOT_FOUND") return null;
      throw error;
    });
  if (!data?.room) {
    return (
      <>
        <PageHeader title="My room" />
        <EmptyState icon={<BedDouble />} title="No room yet" className="mt-6">
          Your room will appear here once {ctx.orgName} adds you to a bed.
        </EmptyState>
      </>
    );
  }
  const { room, history } = data;
  return (
    <>
      <PageHeader
        title="My room"
        subtitle={
          room.phase === "ended"
            ? `You stayed in room ${room.roomNumber}, bed ${room.bedCode} until ${formatDay(room.endDate!)}.`
            : `Room ${room.roomNumber}, bed ${room.bedCode}`
        }
      />
      <section aria-labelledby="where" className="mt-6 rounded-panel border bg-card p-5">
        <h2 id="where" className="font-heading text-xl font-semibold">
          Where
        </h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2">
          <Detail label="Property">{room.propertyName}</Detail>
          <Detail label="Address">{room.address}</Detail>
          {room.blockName ? <Detail label="Block">{room.blockName}</Detail> : null}
          {room.floorLabel ? <Detail label="Floor">{room.floorLabel}</Detail> : null}
          <Detail label="Room">{room.roomNumber}</Detail>
          <Detail label="Room type">
            {room.roomTypeName}, {room.capacity}-bed room
          </Detail>
          <Detail label="Bed">{room.bedCode}</Detail>
          <Detail label="Amenities">
            {room.amenities.length > 0 ? room.amenities.join(", ") : "None listed"}
          </Detail>
        </dl>
      </section>
      <section aria-labelledby="terms" className="mt-6 rounded-panel border bg-card p-5">
        <h2 id="terms" className="font-heading text-xl font-semibold">
          Your stay
        </h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2">
          <Detail label={room.phase === "expected" ? "Arriving" : "Check-in"}>
            {sinceLabel(room)}
          </Detail>
          {room.endDate ? <Detail label="Left">{formatDay(room.endDate)}</Detail> : null}
          <Detail label="Monthly rate">{formatPaise(room.monthlyRatePaise)}</Detail>
          <Detail label="Deposit">{formatPaise(room.depositPaise)}</Detail>
          <Detail label="Billing">{BILLING_CYCLE_LABELS[room.billingCycle]}</Detail>
          {room.phase === "ended" ? null : (
            <Detail label="Notice period">Give {room.noticeDays} days&apos; notice</Detail>
          )}
        </dl>
      </section>
      <section aria-labelledby="history" className="mt-6">
        <h2 id="history" className="font-heading text-xl font-semibold">
          Stay history
        </h2>
        <ol className="mt-3 flex flex-col gap-3">
          {history.map((entry) => (
            <li key={entry.id} className="rounded-panel border bg-card p-4 text-sm">
              <p className="font-medium break-words">
                {entry.propertyName}, room {entry.roomNumber}, bed {entry.bedCode}
              </p>
              <p className="text-muted-foreground">
                {formatDay(entry.startDate)} to {entry.endDate ? formatDay(entry.endDate) : "now"} ·{" "}
                {OUTCOME_LABELS[entry.outcome]}
              </p>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
