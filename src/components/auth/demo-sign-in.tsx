"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ORG_ROLE_LABELS, type OrgRole } from "@/lib/roles";
import { GENERIC_FAILURE, postAuth, tooManyTries } from "./auth-api";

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
    requestAnimationFrame(() => alertRef.current?.focus());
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
          className="text-sm font-medium text-destructive outline-none"
        >
          {error}
        </p>
      ) : null}
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {roles.map((role) => (
          <li key={role}>
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={pending}
              aria-label={`Try the demo as ${ORG_ROLE_LABELS[role]}`}
              onClick={() => tryAs(role)}
            >
              {pending && chosen === role ? "Opening…" : ORG_ROLE_LABELS[role]}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
