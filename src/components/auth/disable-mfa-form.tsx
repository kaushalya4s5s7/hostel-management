"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { GENERIC_FAILURE, postAuth, tooManyTries } from "./auth-api";
import { TextField } from "./text-field";
import { focusWhenReady } from "@/lib/focus";

/**
 * Turns two-step sign-in off (AC6) with the password (re-authentication), through Better
 * Auth's `/two-factor/disable` from the browser. The server refuses it with MFA_REQUIRED while
 * the user's role requires TOTP; the page doesn't offer it then, but the answer is handled.
 */
export function DisableMfaForm() {
  const router = useRouter();
  const alertRef = useRef<HTMLParagraphElement>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function fail(message: string) {
    setError(message);
    focusWhenReady(() => alertRef.current);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!password) return fail("Enter your password.");
    startTransition(async () => {
      const result = await postAuth("/two-factor/disable", { password });
      setPassword("");
      if (result.ok) {
        setError(null);
        router.refresh();
        return;
      }
      fail(
        result.status === 429
          ? tooManyTries(result.retryAfterSeconds)
          : result.code === "MFA_REQUIRED"
            ? (result.message ?? "Your role requires two-step sign-in.")
            : result.code === "INVALID_PASSWORD"
              ? "That password isn't right."
              : GENERIC_FAILURE,
      );
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      {error ? (
        <p
          ref={alertRef}
          role="alert"
          tabIndex={-1}
          className="rounded-xl bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}
      <TextField
        label="Your password"
        name="password"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        required
      />
      <Button type="submit" variant="outline" disabled={pending} aria-disabled={pending}>
        {pending ? "Turning off…" : "Turn off two-step sign-in"}
      </Button>
    </form>
  );
}
