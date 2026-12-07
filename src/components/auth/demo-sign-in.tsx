"use client";

import {
  Building2,
  ClipboardList,
  ShieldCheck,
  User,
  Wallet,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { ORG_ROLE_LABELS, type OrgRole } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { GENERIC_FAILURE, postAuth, tooManyTries } from "./auth-api";
import { focusWhenReady } from "@/lib/focus";

const ROLE_TILES: Readonly<Record<OrgRole, { Icon: LucideIcon; text: string }>> = {
  owner: { Icon: Building2, text: "Everything, including billing and staff" },
  admin: { Icon: ShieldCheck, text: "Runs properties and people" },
  warden: { Icon: ClipboardList, text: "Beds, check-ins and residents" },
  accountant: { Icon: Wallet, text: "Invoices, payments and dues" },
  maintenance: { Icon: Wrench, text: "Repairs and requests" },
  resident: { Icon: User, text: "Your stay, dues and requests" },
};

/**
 * "Try the demo as …" (AC18, ADR-017): one click signs in as the demo organisation's account
 * for that role and lands on its home (`/orgs` forwards staff to the organisation, a resident
 * to the portal). Calls Better Auth's rate-limited route from the browser (retro R17). Shown
 * only when DEMO_MODE=true; the route answers 404 otherwise.
 */
export function DemoSignIn({ roles }: { roles: readonly OrgRole[] }) {
  const router = useRouter();
  const alertRef = useRef<HTMLParagraphElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [chosen, setChosen] = useState<OrgRole | null>(null);

  function fail(message: string) {
    setError(message);
    focusWhenReady(() => alertRef.current);
  }

  function tryAs(role: OrgRole) {
    if (pending) return;
    setChosen(role);
    setError(null);
    startTransition(async () => {
      const result = await postAuth("/demo/sign-in", { role });
      if (result.ok) {
        router.push("/orgs");
        router.refresh();
        return;
      }
      setChosen(null);
      fail(
        result.status === 429
          ? tooManyTries(result.retryAfterSeconds)
          : result.status === 404
            ? "This demo account isn't available right now. Try again later."
            : GENERIC_FAILURE,
      );
    });
  }

  return (
    <section aria-labelledby="demo-heading" className="flex flex-col gap-3">
      <h2 id="demo-heading" className="font-heading text-xl font-semibold">
        Try the demo
      </h2>
      <p className="text-sm text-muted-foreground">
        Sign in to the sample organisation &ldquo;Demo Hostels&rdquo; with one click, as:
      </p>
      {error ? (
        <p
          ref={alertRef}
          role="alert"
          tabIndex={-1}
          className="rounded-xl bg-destructive/10 px-3.5 py-2.5 text-sm font-medium text-destructive"
        >
          {error}
        </p>
      ) : null}
      <ul className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 lg:grid-cols-3">
        {roles.map((role) => {
          const { Icon, text } = ROLE_TILES[role];
          return (
            <li key={role}>
              <button
                type="button"
                disabled={pending}
                data-demo-role={role}
                onClick={() => tryAs(role)}
                className={cn(
                  "flex h-full w-full flex-col items-start gap-1.5 rounded-xl border bg-card p-3.5 text-left transition-colors duration-150",
                  "hover:border-primary/40 hover:bg-accent disabled:pointer-events-none disabled:opacity-60",
                )}
              >
                <span className="flex size-8 items-center justify-center rounded-full bg-accent text-accent-foreground">
                  <Icon aria-hidden="true" className="size-4" />
                </span>
                {/* The name is the content: "Try the demo as Owner", then what the role sees. */}
                <span className="text-sm font-medium">
                  <span className="sr-only">Try the demo as </span>
                  {pending && chosen === role ? "Opening…" : ORG_ROLE_LABELS[role]}
                </span>
                <span className="text-[13px] leading-snug text-muted-foreground">{text}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
