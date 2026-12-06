"use client";

import { Eye, EyeOff } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * A new-password field (ADR-004 UX): a passphrase hint, a live length meter against the
 * account's minimum, a show/hide toggle, and paste allowed (password managers).
 */
export function PasswordField({
  value,
  onChange,
  minLength,
  maxLength,
  error,
  label = "Password",
  name = "password",
}: {
  value: string;
  onChange: (value: string) => void;
  minLength: number;
  maxLength: number;
  error?: string | undefined;
  label?: string;
  name?: string;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  // Characters, not UTF-16 units: the server counts the same way.
  const length = [...value].length;
  const hintId = `${id}-hint`;
  const meterId = `${id}-meter`;
  const errorId = `${id}-error`;

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          name={name}
          type={visible ? "text" : "password"}
          autoComplete="new-password"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={[hintId, meterId, error ? errorId : ""].filter(Boolean).join(" ")}
          required
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={() => setVisible((shown) => !shown)}
          aria-pressed={visible}
          aria-controls={id}
          aria-label={visible ? "Hide password" : "Show password"}
        >
          {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </Button>
      </div>
      <p id={hintId} className="text-sm text-muted-foreground">
        Use at least {minLength} characters. A phrase of 3–4 words, like &ldquo;blue mango rides
        daily&rdquo;, is easy to remember. Spaces and any symbols are fine.
      </p>
      <div className="flex items-center gap-3">
        <meter
          className="h-2 w-full"
          min={0}
          max={minLength}
          low={minLength - 0.5}
          optimum={minLength}
          value={Math.min(length, minLength)}
          aria-label="Password length"
        />
        <span id={meterId} className="shrink-0 text-sm text-muted-foreground tabular-nums">
          {length} of {minLength}+ characters
          {length > maxLength ? ` (at most ${maxLength})` : ""}
        </span>
      </div>
      {error ? (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
