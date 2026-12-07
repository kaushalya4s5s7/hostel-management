"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { GENERIC_FAILURE, postAuth, tooManyTries } from "./auth-api";
import { TextField } from "./text-field";
import { focusWhenReady } from "@/lib/focus";

type Setup = { qrSvg: string; manualKey: string };
type Step =
  | { name: "password" }
  | { name: "scan"; setup: Setup; backupCodes: string[] }
  | { name: "codes"; backupCodes: string[] };

const SIX_DIGITS = /^[0-9]{6}$/;

/**
 * TOTP enrolment (AC6), in three steps:
 * 1. the password (Better Auth's `/two-factor/enable`, called from the browser so its limits
 *    apply, retro R17) returns the authenticator URI and the backup codes;
 * 2. the server renders the QR code and manual key; a code from the app confirms them
 *    (`/two-factor/verify-totp`), and only then is two-step sign-in on;
 * 3. the 10 backup codes are shown, once.
 * The codes live only in this component's memory; leaving early means starting again, which
 * replaces the unconfirmed key and codes.
 */
export function MfaSetup({
  next,
  renderSetup,
}: {
  next: string;
  renderSetup: (input: { totpUri: string }) => Promise<Result<Setup>>;
}) {
  const router = useRouter();
  const [step, setStep] = useState<Step>({ name: "password" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const alertRef = useRef<HTMLParagraphElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Each new step announces itself: focus moves to its heading.
  useEffect(() => {
    if (step.name !== "password") headingRef.current?.focus();
  }, [step.name]);

  function fail(message: string) {
    setError(message);
    focusWhenReady(() => alertRef.current);
  }

  function onPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!password) return fail("Enter your password.");
    startTransition(async () => {
      const result = await postAuth("/two-factor/enable", { password });
      setPassword("");
      if (!result.ok) {
        if (result.code === "TOTP_ALREADY_ENABLED") {
          router.refresh();
          return;
        }
        return fail(
          result.status === 429
            ? tooManyTries(result.retryAfterSeconds)
            : result.code === "INVALID_PASSWORD"
              ? "That password isn't right."
              : GENERIC_FAILURE,
        );
      }
      const data = result.data as { totpURI?: unknown; backupCodes?: unknown } | null;
      if (typeof data?.totpURI !== "string" || !Array.isArray(data.backupCodes)) {
        return fail(GENERIC_FAILURE);
      }
      const rendered = await renderSetup({ totpUri: data.totpURI });
      if (!rendered.ok) return fail(rendered.error.message);
      setError(null);
      setStep({ name: "scan", setup: rendered.data, backupCodes: data.backupCodes.map(String) });
    });
  }

  function onCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || step.name !== "scan") return;
    const value = code.replace(/\s/g, "");
    if (!SIX_DIGITS.test(value)) return fail("Enter the 6-digit code from your app.");
    startTransition(async () => {
      const result = await postAuth("/two-factor/verify-totp", { code: value });
      setCode("");
      if (!result.ok) {
        return fail(
          result.status === 429
            ? tooManyTries(result.retryAfterSeconds)
            : result.status === 401
              ? "That code didn't work. Check that your phone's time is right and enter the newest code."
              : GENERIC_FAILURE,
        );
      }
      setError(null);
      setStep({ name: "codes", backupCodes: step.backupCodes });
    });
  }

  const alert = error ? (
    <p
      ref={alertRef}
      role="alert"
      tabIndex={-1}
      className="rounded-xl bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
    >
      {error}
    </p>
  ) : null;

  if (step.name === "password") {
    return (
      <form onSubmit={onPassword} noValidate className="flex flex-col gap-5">
        {alert}
        <TextField
          label="Your password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint="To protect your account, confirm it's you."
          required
        />
        <Button type="submit" disabled={pending} aria-disabled={pending}>
          {pending ? "Starting…" : "Start set-up"}
        </Button>
      </form>
    );
  }

  if (step.name === "scan") {
    return (
      <form onSubmit={onCode} noValidate className="flex flex-col gap-5">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="font-heading text-xl font-semibold outline-none"
        >
          Scan the code with your authenticator app
        </h2>
        <p className="text-sm text-muted-foreground">
          Use an app such as Google Authenticator, Microsoft Authenticator or 1Password.
        </p>
        <div
          role="img"
          aria-label="QR code to add Jostel to your authenticator app"
          className="size-56 self-center rounded-xl bg-white p-2"
          // Server-rendered by the qrcode package: paths only, no script or style (CSP-safe).
          dangerouslySetInnerHTML={{ __html: step.setup.qrSvg }}
        />
        <div className="flex flex-col gap-1">
          <p className="text-sm">Can&apos;t scan it? Enter this key in the app instead:</p>
          <code
            aria-label="Set-up key"
            className="rounded-xl border bg-muted px-3 py-2 font-mono text-sm break-all"
          >
            {step.setup.manualKey}
          </code>
        </div>
        {alert}
        <TextField
          label="6-digit code from the app"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={7}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          required
        />
        <Button type="submit" disabled={pending} aria-disabled={pending}>
          {pending ? "Checking…" : "Turn on two-step sign-in"}
        </Button>
      </form>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-xl font-semibold outline-none"
      >
        Save your backup codes
      </h2>
      <p>
        Two-step sign-in is on. If you lose your phone, each of these codes signs you in once. Store
        them somewhere safe: they won&apos;t be shown again.
      </p>
      <ul aria-label="Backup codes" className="grid grid-cols-2 gap-2 font-mono text-sm">
        {step.backupCodes.map((backupCode) => (
          <li key={backupCode} className="rounded-xl border px-3 py-2 text-center">
            {backupCode}
          </li>
        ))}
      </ul>
      <Button
        type="button"
        onClick={() => {
          router.push(next);
          router.refresh();
        }}
      >
        I&apos;ve saved my backup codes
      </Button>
    </div>
  );
}
