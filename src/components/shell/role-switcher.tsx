"use client";

import { ChevronDown, KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { DropdownMenu } from "radix-ui";
import { useTransition } from "react";
import { ORG_ROLE_LABELS, type OrgRole } from "@/lib/roles";
import type { Result } from "@/server/errors";
import { toast } from "@/components/ui/toast";

const ITEM =
  "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl px-3 text-sm outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground";

export type SwitchRole = (input: {
  orgSlug: string;
  membershipId: string;
}) => Promise<Result<{ role: OrgRole }>>;

/**
 * The active role with a switcher, for a user who holds several roles in this organisation
 * (spec "Shells", AC13): a Radix menu with one radio item per role (arrow keys, Enter, Escape,
 * focus return). Choosing a role stores it on this session and reloads at the Overview, since
 * the current page may not be the new role's.
 */
export function RoleSwitcher({
  orgSlug,
  activeMembershipId,
  memberships,
  switchRole,
}: {
  orgSlug: string;
  activeMembershipId: string;
  memberships: readonly { membershipId: string; role: OrgRole }[];
  switchRole: SwitchRole;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const active = memberships.find((m) => m.membershipId === activeMembershipId);

  function choose(membershipId: string) {
    if (pending || membershipId === activeMembershipId) return;
    startTransition(async () => {
      const result = await switchRole({ orgSlug, membershipId });
      if (!result.ok) {
        toast({ title: result.error.message, variant: "error" });
        return;
      }
      toast({ title: `You are now working as ${ORG_ROLE_LABELS[result.data.role]}.` });
      router.push(`/o/${orgSlug}`);
      router.refresh();
    });
  }

  // Non-modal: a modal menu hides the page with aria-hidden while its links stay focusable
  // (axe aria-hidden-focus); arrow keys, Escape and focus return still work.
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        disabled={pending}
        aria-label={`Role: ${active ? ORG_ROLE_LABELS[active.role] : ""}, switch role`}
        className="-ml-1 flex min-h-11 items-center gap-1.5 rounded-full px-1 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground aria-expanded:bg-muted"
      >
        <KeyRound aria-hidden="true" className="size-3.5 shrink-0" />
        <span>{active ? ORG_ROLE_LABELS[active.role] : ""}</span>
        <ChevronDown aria-hidden="true" className="size-4" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 w-56 max-w-[calc(100vw-1rem)] rounded-2xl border bg-popover p-1.5 text-popover-foreground shadow-float"
        >
          <DropdownMenu.Label className="px-3 py-2 text-sm font-medium">Work as</DropdownMenu.Label>
          <DropdownMenu.RadioGroup value={activeMembershipId} onValueChange={choose}>
            {memberships.map((membership) => (
              <DropdownMenu.RadioItem
                key={membership.membershipId}
                value={membership.membershipId}
                className={ITEM}
              >
                <span
                  aria-hidden="true"
                  className="size-2 rounded-full border border-current data-[active=true]:bg-current"
                  data-active={membership.membershipId === activeMembershipId}
                />
                {ORG_ROLE_LABELS[membership.role]}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
