import { DEFAULT_TIME_ZONE } from "@/lib/dates";

const asOfFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: DEFAULT_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

/** "As of 10:42 am": the instant a metric or list was computed at (spec "Time and scope"). */
export function AsOf({ iso }: { iso: string }) {
  return (
    <p className="text-[13px] text-muted-foreground">
      As of {asOfFormat.format(new Date(iso)).toLowerCase()}
    </p>
  );
}
