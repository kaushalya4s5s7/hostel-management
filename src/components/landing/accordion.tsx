"use client";

import { Plus } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface AccordionItem {
  id: string;
  title: string;
  body: ReactNode;
}

/**
 * WAI-ARIA accordion: each title is a button inside a heading, with `aria-expanded` and
 * `aria-controls`; hairline dividers. One item open at a time; `defaultOpen` opens the first.
 */
export function Accordion({
  items,
  headingLevel = 3,
  defaultOpen = false,
}: {
  items: readonly AccordionItem[];
  headingLevel?: 2 | 3 | 4;
  defaultOpen?: boolean;
}) {
  const base = useId();
  const [openId, setOpenId] = useState<string | null>(defaultOpen ? (items[0]?.id ?? null) : null);
  const Heading = `h${headingLevel}` as const;

  return (
    <div className="border-t border-[var(--ld-line)]">
      {items.map((item) => {
        const open = openId === item.id;
        const panelId = `${base}-${item.id}-panel`;
        const buttonId = `${base}-${item.id}-button`;
        return (
          <div key={item.id} className="border-b border-[var(--ld-line)]">
            <Heading className="m-0">
              <button
                type="button"
                id={buttonId}
                aria-expanded={open}
                aria-controls={panelId}
                onClick={() => setOpenId(open ? null : item.id)}
                className="flex min-h-14 w-full items-center justify-between gap-6 py-5 text-left text-lg font-normal tracking-tight sm:text-xl"
              >
                {item.title}
                <Plus
                  aria-hidden="true"
                  className={cn(
                    "size-5 shrink-0 transition-transform duration-200 motion-reduce:transition-none",
                    open && "rotate-45",
                  )}
                />
              </button>
            </Heading>
            <div
              id={panelId}
              role="region"
              aria-labelledby={buttonId}
              hidden={!open}
              className="pb-6 text-base leading-relaxed text-[var(--ld-muted)]"
            >
              {item.body}
            </div>
          </div>
        );
      })}
    </div>
  );
}
