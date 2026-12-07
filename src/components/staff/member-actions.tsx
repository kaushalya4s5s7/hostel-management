"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { ORG_ROLE_LABELS, type OrgRole } from "@/lib/roles";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

type ChangeRole = (input: {
  orgSlug: string;
  membershipId: string;
  role: string;
}) => Promise<Result<{ role: OrgRole }>>;
type Revoke = (input: {
  orgSlug: string;
  membershipId: string;
  reason: string;
}) => Promise<Result<{ sessionsEnded: number }>>;

interface Member {
  membershipId: string;
  name: string;
  role: OrgRole;
}

const FIELD =
  "rounded-xl border border-input bg-card px-3.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-invalid:border-destructive";

/**
 * A member's row actions on the Staff page (AC12): change the role, or revoke with a reason.
 * Each opens a confirmation dialog; errors show inside it (field errors next to the field);
 * one request per double click; the page refreshes after a change.
 */
export function MemberActions({
  orgSlug,
  member,
  roles,
  changeRole,
  revoke,
}: {
  orgSlug: string;
  member: Member;
  /** The roles the viewer may give (assignableRoles). */
  roles: readonly OrgRole[];
  changeRole: ChangeRole;
  revoke: Revoke;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <ChangeRoleDialog
        orgSlug={orgSlug}
        member={member}
        roles={roles.filter((role) => role !== member.role)}
        submit={changeRole}
      />
      <RevokeDialog orgSlug={orgSlug} member={member} submit={revoke} />
    </div>
  );
}

function FormError({ message }: { message: string | undefined }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {message}
    </p>
  );
}

function ChangeRoleDialog({
  orgSlug,
  member,
  roles,
  submit,
}: {
  orgSlug: string;
  member: Member;
  roles: readonly OrgRole[];
  submit: ChangeRole;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<OrgRole | "">("");
  const [error, setError] = useState<{ field?: string; form?: string }>({});
  const [pending, startTransition] = useTransition();

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setRole("");
      setError({});
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!role) {
      setError({ field: "Choose a role." });
      document.getElementById(`${id}-role`)?.focus();
      return;
    }
    startTransition(async () => {
      const result = await submit({ orgSlug, membershipId: member.membershipId, role });
      if (result.ok) {
        setOpen(false);
        toast({ title: `${member.name} is now ${ORG_ROLE_LABELS[result.data.role]}.` });
        router.refresh();
        return;
      }
      const field = result.error.fieldErrors?.role?.[0];
      if (field || result.error.code === "ROLE_NOT_ASSIGNABLE") {
        setError({ field: field ?? result.error.message });
        document.getElementById(`${id}-role`)?.focus();
      } else {
        setError({ form: result.error.message });
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" aria-label={`Change role of ${member.name}`}>
          Change role
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Change role of {member.name}</DialogTitle>
        <DialogDescription>
          Now {ORG_ROLE_LABELS[member.role]}. What they can see and do follows the new role from
          their next page.
        </DialogDescription>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormError message={error.form} />
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-role`}>New role</Label>
            <select
              id={`${id}-role`}
              name="role"
              value={role}
              onChange={(e) => setRole(e.target.value as OrgRole)}
              aria-invalid={error.field ? true : undefined}
              aria-describedby={error.field ? `${id}-role-error` : undefined}
              required
              className={`h-11 ${FIELD}`}
            >
              <option value="" disabled>
                Choose a role
              </option>
              {roles.map((option) => (
                <option key={option} value={option}>
                  {ORG_ROLE_LABELS[option]}
                </option>
              ))}
            </select>
            {error.field ? (
              <p id={`${id}-role-error`} className="text-sm text-destructive">
                {error.field}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending} aria-disabled={pending}>
              {pending ? "Changing…" : "Change role"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RevokeDialog({
  orgSlug,
  member,
  submit,
}: {
  orgSlug: string;
  member: Member;
  submit: Revoke;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<{ field?: string; form?: string }>({});
  const [pending, startTransition] = useTransition();

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setReason("");
      setError({});
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!reason.trim()) {
      setError({ field: "Give a reason." });
      document.getElementById(`${id}-reason`)?.focus();
      return;
    }
    startTransition(async () => {
      const result = await submit({ orgSlug, membershipId: member.membershipId, reason });
      if (result.ok) {
        setOpen(false);
        toast({ title: `${member.name}'s access is revoked. They are signed out everywhere.` });
        router.refresh();
        return;
      }
      const field = result.error.fieldErrors?.reason?.[0];
      if (field) {
        setError({ field });
        document.getElementById(`${id}-reason`)?.focus();
      } else {
        setError({ form: result.error.message });
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button type="button" variant="destructive" aria-label={`Revoke ${member.name}`}>
          Revoke
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Revoke {member.name}?</DialogTitle>
        <DialogDescription>
          They lose their {ORG_ROLE_LABELS[member.role]} role here and are signed out on every
          device at once. Other organisations they belong to keep working after they sign in again.
        </DialogDescription>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormError message={error.form} />
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-reason`}>Reason</Label>
            <textarea
              id={`${id}-reason`}
              name="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={500}
              rows={3}
              required
              aria-invalid={error.field ? true : undefined}
              aria-describedby={`${id}-reason-hint${error.field ? ` ${id}-reason-error` : ""}`}
              className={`min-h-20 py-2 ${FIELD}`}
            />
            <p id={`${id}-reason-hint`} className="text-sm text-muted-foreground">
              Shown in the activity log.
            </p>
            {error.field ? (
              <p id={`${id}-reason-error`} className="text-sm text-destructive">
                {error.field}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="destructive" disabled={pending} aria-disabled={pending}>
              {pending ? "Revoking…" : "Revoke access"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
