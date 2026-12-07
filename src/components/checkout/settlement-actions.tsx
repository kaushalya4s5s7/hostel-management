"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { formatPaise } from "@/lib/money";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { FIELD_CLASS } from "@/components/inventory/form-kit";

type Action = (input: Record<string, unknown>) => Promise<Result<unknown>>;

/**
 * What a role can do with a submitted settlement (F10.2): staff "Submit for approval"; an
 * approver "Approve" (sends the refundable balance it shows, so a change since the page loaded is
 * refused) or "Return" with a reason. The threshold note says why the submitter may not approve.
 */
export function SettlementActions({
  orgSlug,
  settlementId,
  status,
  refundablePaise,
  thresholdPaise,
  canSubmit,
  canApprove,
  submit,
  approve,
  giveBack,
}: {
  orgSlug: string;
  settlementId: string;
  status: string;
  refundablePaise: number;
  thresholdPaise: number;
  canSubmit: boolean;
  canApprove: boolean;
  submit: Action;
  approve: Action;
  giveBack: Action;
}) {
  const router = useRouter();
  const id = useId();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function run(action: Action, input: Record<string, unknown>, done: string) {
    if (pending) return;
    startTransition(async () => {
      const result = await action({ orgSlug, settlementId, ...input });
      if (result.ok) {
        setError(null);
        setReason("");
        toast({ title: done });
        router.refresh();
        return;
      }
      setError(result.error.fieldErrors?.reason?.[0] ?? result.error.message);
    });
  }

  const submittable = canSubmit && (status === "draft" || status === "returned");
  const decidable = canApprove && (status === "pending_approval" || status === "disputed");
  if (!submittable && !decidable) return null;

  return (
    <div className="flex flex-col gap-3">
      {error ? (
        <p role="alert" className="rounded-xl bg-destructive/10 px-3.5 py-2.5 text-destructive">
          {error}
        </p>
      ) : null}
      {submittable ? (
        <div>
          <Button
            type="button"
            disabled={pending}
            onClick={() => run(submit, {}, "Settlement submitted for approval.")}
          >
            Submit for approval
          </Button>
        </div>
      ) : null}
      {decidable ? (
        <div className="flex flex-col gap-3">
          <p className="text-muted-foreground">
            A refundable balance of {formatPaise(thresholdPaise)} or more needs a second person: the
            one who submitted it can&apos;t approve it.
          </p>
          <div className="flex flex-wrap gap-2">
            {status === "pending_approval" ? (
              <Button
                type="button"
                disabled={pending}
                onClick={() =>
                  run(approve, { expectedRefundablePaise: refundablePaise }, "Settlement approved.")
                }
              >
                Approve {formatPaise(refundablePaise)}
              </Button>
            ) : null}
          </div>
          <Label htmlFor={`${id}-reason`}>Reason for returning it</Label>
          <input
            id={`${id}-reason`}
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
            className={FIELD_CLASS}
          />
          <div>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => run(giveBack, { reason }, "Settlement returned.")}
            >
              Return
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
