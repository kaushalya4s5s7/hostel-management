/**
 * Usage against a quota: label and numbers in text, a bar as decoration (never colour alone).
 * Full or over the quota adds the words "limit reached".
 */
export function UsageBar({ label, used, max }: { label: string; used: number; max: number }) {
  const percent = Math.min(100, Math.round((used / max) * 100));
  const full = used >= max;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">{label}</span>
        <span>
          {used} of {max} used{full ? " (limit reached)" : ""}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.min(used, max)}
        aria-valuetext={`${used} of ${max} used`}
        className="mt-2 h-2.5 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={`h-full rounded-full ${full ? "bg-destructive" : "bg-primary"}`}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}
