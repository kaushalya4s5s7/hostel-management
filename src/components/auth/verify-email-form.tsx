"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { TextField } from "./text-field";
import { focusWhenReady } from "@/lib/focus";

/** What Better Auth's email-code endpoints answer with, in words a user can act on. */
const MESSAGES: Record<string, string> = {
  INVALID_OTP: "That code is not right. Check the email and try again.",
  OTP_EXPIRED: "That code has expired. Send a new code.",
  TOO_MANY_ATTEMPTS: "Too many wrong tries for this code. Send a new code.",
  USER_NOT_FOUND: "That code is not right. Check the email and try again.",
  INVALID_EMAIL: "Enter the email address you signed up with.",
};
const RATE_LIMITED = "Too many tries. Wait a minute, then try again.";
const GENERIC = "Something went wrong. Please try again.";

async function post(path: string, body: Record<string, string>) {
  const response = await fetch(`/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  if (response.ok) return { ok: true as const };
  if (response.status === 429) return { ok: false as const, message: RATE_LIMITED };
  const data = (await response.json().catch(() => null)) as { code?: string } | null;
  return { ok: false as const, message: MESSAGES[data?.code ?? ""] ?? GENERIC };
}

/**
 * Email verification by 6-digit code (AC3, ADR-021). Talks to Better Auth's own routes, so
 * their database-backed rate limits apply; a correct code signs the user in.
 */
export function VerifyEmailForm({
  defaultEmail,
  validMinutes,
}: {
  defaultEmail: string;
  validMinutes: number;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [email, setEmail] = useState(defaultEmail);
  const [code, setCode] = useState("");
  const [error, setError] = useState<{ field: "email" | "code"; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [resending, startResend] = useTransition();

  const focusError = () =>
    focusWhenReady(() => formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']"));

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setNotice(null);
    if (!email.trim()) {
      setError({ field: "email", message: MESSAGES.INVALID_EMAIL ?? GENERIC });
      focusError();
      return;
    }
    if (!/^[0-9]{6}$/.test(code.trim())) {
      setError({ field: "code", message: "Enter the 6-digit code from the email." });
      focusError();
      return;
    }
    startTransition(async () => {
      const result = await post("/email-otp/verify-email", { email, otp: code.trim() });
      if (result.ok) {
        // Signed in by the verification (session cookie set): /orgs sends the user on to their
        // organisation, the picker or the resident portal.
        router.push("/orgs");
        router.refresh();
        return;
      }
      setError({ field: "code", message: result.message });
      setCode("");
      focusError();
    });
  }

  function resend() {
    if (resending) return;
    setError(null);
    if (!email.trim()) {
      setError({ field: "email", message: MESSAGES.INVALID_EMAIL ?? GENERIC });
      focusError();
      return;
    }
    startResend(async () => {
      const result = await post("/email-otp/send-verification-otp", {
        email,
        type: "email-verification",
      });
      if (result.ok) setNotice(`We sent a new code. It is valid for ${validMinutes} minutes.`);
      else setError({ field: "code", message: result.message });
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <TextField
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        inputMode="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={error?.field === "email" ? error.message : undefined}
        required
      />
      <TextField
        label="Verification code"
        name="code"
        autoComplete="one-time-code"
        inputMode="numeric"
        maxLength={6}
        hint={`6 digits, valid for ${validMinutes} minutes.`}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ""))}
        error={error?.field === "code" ? error.message : undefined}
        required
      />
      <p aria-live="polite" className="text-sm text-muted-foreground empty:hidden">
        {notice}
      </p>
      <Button type="submit" disabled={pending} aria-disabled={pending}>
        {pending ? "Checking…" : "Verify email"}
      </Button>
      <Button
        type="button"
        variant="outline"
        onClick={resend}
        disabled={resending}
        aria-disabled={resending}
      >
        {resending ? "Sending…" : "Send a new code"}
      </Button>
    </form>
  );
}
