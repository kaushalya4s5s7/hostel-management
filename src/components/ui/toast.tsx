"use client";

import { CircleAlert, CircleCheck, X } from "lucide-react";
import { Toast as ToastPrimitive } from "radix-ui";
import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";

/**
 * Toasts on Radix Toast: announced to screen readers, dismissible by keyboard and swipe, and
 * CSP-clean (no injected <style>, unlike sonner, which the nonce-based CSP blocks).
 *
 *   toast({ title: "Payment recorded", description: "Receipt R-0042" });
 *   toast({ title: "Payment not recorded", description: "…", variant: "error" });
 */
export type ToastVariant = "success" | "error";

export interface ToastInput {
  title: string;
  description?: string;
  variant?: ToastVariant;
}

interface ToastItem extends ToastInput {
  id: number;
}

const MAX_VISIBLE = 3;
let items: readonly ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function publish(next: readonly ToastItem[]): void {
  items = next;
  for (const listener of listeners) listener();
}

/**
 * Keeps at most MAX_VISIBLE toasts by dropping the oldest success toasts. An error is never
 * dropped: it stays until the person dismisses it.
 */
function capped(list: readonly ToastItem[]): readonly ToastItem[] {
  const out = [...list];
  while (out.length > MAX_VISIBLE) {
    const oldestSuccess = out.findIndex((item) => item.variant !== "error");
    if (oldestSuccess < 0) break;
    out.splice(oldestSuccess, 1);
  }
  return out;
}

export function toast(input: ToastInput): number {
  const id = nextId++;
  publish(capped([...items, { ...input, id }]));
  return id;
}

/** The toasts on screen, oldest first. */
export function currentToasts(): readonly ToastItem[] {
  return items;
}

export function dismissToast(id: number): void {
  publish(items.filter((item) => item.id !== id));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const EMPTY: readonly ToastItem[] = [];

const ICONS = { success: CircleCheck, error: CircleAlert } as const;

/** Mount once, in the root layout. */
export function Toaster() {
  const current = useSyncExternalStore(subscribe, currentToasts, () => EMPTY);

  return (
    <ToastPrimitive.Provider swipeDirection="right" label="Notifications">
      {current.map(({ id, title, description, variant = "success" }) => {
        const Icon = ICONS[variant];
        return (
          <ToastPrimitive.Root
            key={id}
            // Errors stay until dismissed: the person needs time to read what went wrong.
            duration={variant === "error" ? Infinity : 5000}
            type={variant === "error" ? "foreground" : "background"}
            onOpenChange={(open) => {
              if (!open) dismissToast(id);
            }}
            className={cn(
              "grid grid-cols-[auto_1fr_auto] items-start gap-3 rounded-panel border bg-popover p-4 text-popover-foreground shadow-float",
              "data-[state=closed]:animate-out data-[state=closed]:fade-out-80 data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom-4",
              "data-[swipe=end]:animate-out data-[swipe=move]:translate-x-(--radix-toast-swipe-move-x)",
            )}
          >
            <Icon
              aria-hidden="true"
              className={cn(
                "mt-0.5 size-5",
                variant === "error" ? "text-destructive" : "text-vacant",
              )}
            />
            <div className="grid gap-1">
              <ToastPrimitive.Title className="text-sm font-semibold">{title}</ToastPrimitive.Title>
              {description ? (
                <ToastPrimitive.Description className="text-sm text-muted-foreground">
                  {description}
                </ToastPrimitive.Description>
              ) : null}
            </div>
            <ToastPrimitive.Close
              aria-label="Dismiss"
              className="-m-2 flex size-11 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
            >
              <X aria-hidden="true" className="size-4" />
            </ToastPrimitive.Close>
          </ToastPrimitive.Root>
        );
      })}
      <ToastPrimitive.Viewport className="fixed right-0 bottom-0 z-50 flex w-full max-w-sm flex-col gap-2 p-4 outline-none" />
    </ToastPrimitive.Provider>
  );
}
