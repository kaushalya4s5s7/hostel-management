"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface ShowcaseTab {
  id: string;
  label: string;
  panel: ReactNode;
}

/** WAI-ARIA tabs (automatic activation): arrow keys, Home and End move focus and selection. */
export function ShowcaseTabs({ tabs }: { tabs: readonly ShowcaseTab[] }) {
  const base = useId();
  const [selected, setSelected] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const last = tabs.length - 1;
    const next =
      event.key === "ArrowRight"
        ? selected === last
          ? 0
          : selected + 1
        : event.key === "ArrowLeft"
          ? selected === 0
            ? last
            : selected - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setSelected(next);
    buttons.current[next]?.focus();
  }

  return (
    <div>
      <div
        role="tablist"
        aria-label="Product areas"
        onKeyDown={onKeyDown}
        className="-mx-5 flex gap-7 overflow-x-auto border-b border-[var(--ld-line)] px-5 sm:mx-0 sm:px-0"
      >
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`${base}-${tab.id}-tab`}
            aria-selected={selected === index}
            aria-controls={`${base}-${tab.id}-panel`}
            tabIndex={selected === index ? 0 : -1}
            onClick={() => setSelected(index)}
            className={cn(
              "min-h-12 shrink-0 border-b-2 py-3 text-[13px] font-medium tracking-[0.08em] whitespace-nowrap uppercase",
              selected === index
                ? "border-[var(--ld-fg)] text-[var(--ld-fg)]"
                : "border-transparent text-[var(--ld-muted)] hover:text-[var(--ld-fg)]",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab, index) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`${base}-${tab.id}-panel`}
          aria-labelledby={`${base}-${tab.id}-tab`}
          hidden={selected !== index}
          className="pt-8 sm:pt-10"
        >
          {tab.panel}
        </div>
      ))}
    </div>
  );
}
