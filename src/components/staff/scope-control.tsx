"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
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
import { toast } from "@/components/ui/toast";

type SetScope = (input: {
  orgSlug: string;
  membershipId: string;
  allProperties: boolean;
  propertyIds: string[];
}) => Promise<Result<{ allProperties: boolean; propertyIds: string[] }>>;

interface Option {
  id: string;
  name: string;
  code: string;
}

/** A staff member's property scope in words (also read by the Staff table). */
export function scopeLabel(allProperties: boolean, propertyIds: readonly string[]): string {
  if (allProperties) return "All properties";
  if (propertyIds.length === 0) return "No properties";
  return propertyIds.length === 1 ? "1 property" : `${propertyIds.length} properties`;
}

/**
 * Set which properties a staff member works on (AC2): all of them, or a chosen list. A member
 * outside the scope of a property sees nothing of it. Errors show inside the dialog; one
 * request per double click; the page refreshes after a change.
 */
export function ScopeControl({
  orgSlug,
  member,
  properties,
  submit,
}: {
  orgSlug: string;
  member: { membershipId: string; name: string; allProperties: boolean; propertyIds: string[] };
  properties: readonly Option[];
  submit: SetScope;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(member.allProperties);
  const [chosen, setChosen] = useState<string[]>(member.propertyIds);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setAll(member.allProperties);
      setChosen(member.propertyIds);
      setError(undefined);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        membershipId: member.membershipId,
        allProperties: all,
        propertyIds: all ? [] : chosen,
      });
      if (result.ok) {
        setOpen(false);
        toast({ title: `${member.name}: ${scopeLabel(all, all ? [] : chosen)}.` });
        router.refresh();
        return;
      }
      setError(result.error.message);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" aria-label={`Set properties of ${member.name}`}>
          Properties
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Properties of {member.name}</DialogTitle>
        <DialogDescription>
          They see and work on only the properties you choose. Anything else is hidden from them.
        </DialogDescription>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <fieldset className="flex flex-col gap-3">
            <legend className="sr-only">Scope</legend>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="radio"
                name={`${id}-scope`}
                checked={all}
                onChange={() => setAll(true)}
                className="size-5"
              />
              All properties
            </label>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="radio"
                name={`${id}-scope`}
                checked={!all}
                onChange={() => setAll(false)}
                className="size-5"
              />
              Only the properties I choose
            </label>
          </fieldset>
          {all ? null : properties.length === 0 ? (
            <p className="text-sm text-muted-foreground">Add a property first.</p>
          ) : (
            <fieldset className="flex max-h-60 flex-col overflow-y-auto">
              <legend className="mb-1 text-sm font-medium">Properties</legend>
              {properties.map((property) => (
                <label key={property.id} className="flex min-h-11 items-center gap-3 text-sm">
                  <input
                    type="checkbox"
                    checked={chosen.includes(property.id)}
                    onChange={(event) =>
                      setChosen((current) =>
                        event.target.checked
                          ? [...current, property.id]
                          : current.filter((value) => value !== property.id),
                      )
                    }
                    className="size-5"
                  />
                  {property.name} ({property.code})
                </label>
              ))}
            </fieldset>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending} aria-disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
