import {
  BED_STATES,
  BedStateBadge,
  bedStateLabel,
  type BedState,
} from "@/components/bed-state-badge";

interface Room {
  code: string;
  beds: readonly { code: string; state: BedState }[];
}

// Illustrative only: the landing page has no tenant data (it is public).
const ROOMS: readonly Room[] = [
  {
    code: "201",
    beds: [
      { code: "A", state: "occupied" },
      { code: "B", state: "occupied" },
      { code: "C", state: "vacant" },
    ],
  },
  {
    code: "202",
    beds: [
      { code: "A", state: "reserved" },
      { code: "B", state: "occupied" },
    ],
  },
  {
    code: "203",
    beds: [
      { code: "A", state: "cleaning" },
      { code: "B", state: "occupied" },
      { code: "C", state: "occupied" },
      { code: "D", state: "vacant" },
    ],
  },
  {
    code: "204",
    beds: [
      { code: "A", state: "maintenance" },
      { code: "B", state: "blocked" },
    ],
  },
];

function countByState(): Record<BedState, number> {
  const counts = Object.fromEntries(BED_STATES.map((state) => [state, 0])) as Record<
    BedState,
    number
  >;
  for (const room of ROOMS) for (const bed of room.beds) counts[bed.state] += 1;
  return counts;
}

/** A static picture of the bed board the product is built around (feature 2 makes it real). */
export function BedBoardExample() {
  const counts = countByState();
  const total = ROOMS.reduce((sum, room) => sum + room.beds.length, 0);

  return (
    <figure className="rounded-xl border bg-card text-card-foreground shadow-sm">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b px-4 py-3">
        <span className="font-heading text-base font-semibold">Second floor</span>
        <span className="text-sm text-muted-foreground">
          Example board: {counts.occupied} of {total} beds occupied
        </span>
      </figcaption>
      <ul className="grid gap-3 p-4 sm:grid-cols-2">
        {ROOMS.map((room) => (
          <li key={room.code} className="rounded-lg border bg-background p-3">
            <h3 className="mb-2 text-sm font-semibold">Room {room.code}</h3>
            <ul className="grid gap-1.5">
              {room.beds.map((bed) => (
                <li
                  key={bed.code}
                  className="flex items-center justify-between gap-2 text-sm"
                  aria-label={`Bed ${room.code}-${bed.code}: ${bedStateLabel(bed.state)}`}
                >
                  <span aria-hidden="true" className="tabular-nums">
                    {room.code}-{bed.code}
                  </span>
                  <BedStateBadge state={bed.state} />
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </figure>
  );
}
