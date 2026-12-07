"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import type {
  MatchedSettlement,
  MatchCandidate,
  ReviewedClaim,
  SyncedSettlements,
} from "@/server/payments";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import { FIELD_CLASS, FormAlert, messagesOf } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

/** "Fetch settlements" (`reconciliation.manage`): a date range of at most 31 days. */
export function SyncSettlements({
  orgSlug,
  from,
  to,
  max,
  sync,
}: {
  orgSlug: string;
  from: string;
  to: string;
  max: string;
  sync: (input: Record<string, unknown>) => Promise<Result<SyncedSettlements>>;
}) {
  const router = useRouter();
  const [first, setFirst] = useState(from);
  const [last, setLast] = useState(to);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await sync({ orgSlug, from: first, to: last });
      if (result.ok) {
        setErrors({});
        toast({
          title: `${result.data.stored} stored, ${result.data.matched} matched, ${result.data.skipped} skipped.`,
        });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
    });
  }
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-wrap items-end gap-3">
      <FormAlert message={errors._form} />
      <TextField
        label="From"
        name="from"
        type="date"
        max={max}
        value={first}
        onChange={(e) => setFirst(e.target.value)}
        error={errors.from}
      />
      <TextField
        label="To"
        name="to"
        type="date"
        max={max}
        value={last}
        onChange={(e) => setLast(e.target.value)}
        error={errors.to}
      />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Fetching…" : "Fetch settlements"}
      </Button>
    </form>
  );
}

/** "Match" on an unmatched settlement: pick the online payment of the same amount. */
export function MatchSettlement({
  orgSlug,
  settlementId,
  candidates,
  match,
}: {
  orgSlug: string;
  settlementId: string;
  candidates: readonly MatchCandidate[];
  match: (input: Record<string, unknown>) => Promise<Result<MatchedSettlement>>;
}) {
  const router = useRouter();
  const [paymentId, setPaymentId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (candidates.length === 0) {
    return <span className="text-muted-foreground">No payment of this amount to match.</span>;
  }
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !paymentId) return;
    startTransition(async () => {
      const result = await match({ orgSlug, settlementId, paymentId });
      if (result.ok) {
        setError(null);
        toast({ title: result.data.recovered ? "Matched, and the payment recorded." : "Matched." });
        router.refresh();
        return;
      }
      setError(result.error.message);
    });
  }
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-2">
      <Label htmlFor={`match-${settlementId}`} className="sr-only">
        Payment to match
      </Label>
      <select
        id={`match-${settlementId}`}
        value={paymentId}
        onChange={(e) => setPaymentId(e.target.value)}
        className={FIELD_CLASS}
      >
        <option value="">Choose a payment</option>
        {candidates.map((candidate) => (
          <option key={candidate.paymentId} value={candidate.paymentId}>
            {candidate.label}
          </option>
        ))}
      </select>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <Button type="submit" size="sm" variant="secondary" disabled={pending || !paymentId}>
        {pending ? "Matching…" : "Match"}
      </Button>
    </form>
  );
}

/** "Review" on a claim: the proof, then Accept or Reject (a note is needed to reject). */
export function ReviewClaim({
  orgSlug,
  paymentId,
  proofDocumentId,
  review,
}: {
  orgSlug: string;
  paymentId: string;
  proofDocumentId: string | null;
  review: (input: Record<string, unknown>) => Promise<Result<ReviewedClaim>>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  function decide(decision: "accept" | "reject") {
    if (pending) return;
    startTransition(async () => {
      const result = await review({
        orgSlug,
        paymentId,
        decision,
        ...(note.trim() ? { note } : {}),
      });
      if (result.ok) {
        setOpen(false);
        setErrors({});
        toast({ title: decision === "accept" ? "Accepted." : "Rejected." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
    });
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="secondary">
          Review
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Review payment claim</DialogTitle>
        <DialogDescription>
          Check the proof. Accepting records the payment and gives a receipt.
        </DialogDescription>
        <FormAlert message={errors._form} />
        {proofDocumentId ? (
          <a
            href={`/api/payment-proofs/${proofDocumentId}?org=${encodeURIComponent(orgSlug)}`}
            className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            Open the proof (downloads the file)
          </a>
        ) : null}
        <div className="flex flex-col gap-2">
          <Label htmlFor="review-note">Note (needed to reject)</Label>
          <textarea
            id="review-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={500}
            aria-invalid={errors.note ? true : undefined}
            className={`${FIELD_CLASS} h-auto py-2`}
          />
          {errors.note ? <p className="text-sm text-destructive">{errors.note}</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => decide("accept")} disabled={pending}>
            Accept
          </Button>
          <Button variant="secondary" onClick={() => decide("reject")} disabled={pending}>
            Reject
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
