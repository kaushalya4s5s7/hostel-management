import { Skeleton } from "@/components/ui/skeleton";

/** The loading state of a portal page (`loading.tsx`): a title and two cards, announced once. */
export function PortalPageSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="flex flex-col gap-4">
      <Skeleton className="h-10 w-2/3" />
      <Skeleton className="h-32 w-full rounded-panel" />
      <Skeleton className="h-24 w-full rounded-panel" />
    </div>
  );
}
