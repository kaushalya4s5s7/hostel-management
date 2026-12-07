"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

/**
 * "Invite to portal" / "Send the link again" (F4.3). Re-sending replaces the previous link. A
 * resident without an email gets a hint instead of a button.
 */
export function InviteResident({
  orgSlug,
  residentId,
  hasEmail,
  hasAccount,
  invited,
  invite,
}: {
  orgSlug: string;
  residentId: string;
  hasEmail: boolean;
  hasAccount: boolean;
  invited: boolean;
  invite: (input: Record<string, unknown>) => Promise<Result<{ mailed: boolean; resent: boolean }>>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (hasAccount) {
    return <p className="text-sm text-muted-foreground">This resident has portal access.</p>;
  }
  if (!hasEmail) {
    return (
      <p className="text-sm text-muted-foreground">
        Add an email address below to invite this resident to the portal.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="secondary"
        className="self-start"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await invite({ orgSlug, residentId });
            if (result.ok) {
              setError(null);
              toast({
                title: result.data.mailed
                  ? result.data.resent
                    ? "A new link was sent."
                    : "Invitation sent."
                  : "Invitation saved, but the email could not be sent. Try again later.",
              });
              router.refresh();
            } else {
              setError(result.error.message);
            }
          })
        }
      >
        {pending ? "Sending…" : invited ? "Send the link again" : "Invite to portal"}
      </Button>
      {invited ? (
        <p className="text-sm text-muted-foreground">Sending again replaces the previous link.</p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
