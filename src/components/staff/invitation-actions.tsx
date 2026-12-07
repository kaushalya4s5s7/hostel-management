"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

type Input = { orgSlug: string; invitationId: string };

/** Re-send (new link, the old one stops working) or revoke one pending invitation (AC10). */
export function InvitationActions({
  orgSlug,
  invitationId,
  email,
  resend,
  revoke,
}: {
  orgSlug: string;
  invitationId: string;
  email: string;
  resend: (input: Input) => Promise<Result<{ mailed: boolean }>>;
  revoke: (input: Input) => Promise<Result<{ revoked: boolean }>>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function run(kind: "resend" | "revoke") {
    if (pending) return;
    startTransition(async () => {
      const input = { orgSlug, invitationId };
      const result = kind === "resend" ? await resend(input) : await revoke(input);
      if (!result.ok) {
        toast({ title: result.error.message, variant: "error" });
      } else if (kind === "revoke") {
        toast({ title: `Invitation for ${email} revoked.` });
      } else {
        const mailed = (result.data as { mailed: boolean }).mailed;
        toast(
          mailed
            ? { title: `New invitation link sent to ${email}.` }
            : { title: "The email could not be sent. Try again later.", variant: "error" },
        );
      }
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        variant="outline"
        disabled={pending}
        aria-disabled={pending}
        onClick={() => run("resend")}
        aria-label={`Re-send invitation to ${email}`}
      >
        Re-send
      </Button>
      <Button
        type="button"
        variant="destructive"
        disabled={pending}
        aria-disabled={pending}
        onClick={() => run("revoke")}
        aria-label={`Revoke invitation to ${email}`}
      >
        Revoke
      </Button>
    </div>
  );
}
