"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface DaySlide {
  id: string;
  role: string;
  title: string;
  text: string;
  panel: ReactNode;
}

const BUTTON =
  "inline-flex size-11 items-center justify-center rounded-full border border-[var(--ld-line)] text-[var(--ld-fg)] hover:bg-[var(--ld-mint)] disabled:opacity-40 disabled:hover:bg-transparent";

/**
 * One horizontal carousel (brand-jostel AC6): CSS scroll-snap, previous and next buttons, a
 * position line and dots (the active one brass), arrow keys on the focused track, swipe. It
 * never moves by itself. Without JavaScript it is a scrollable strip.
 */
export function DayCarousel({ slides }: { slides: readonly DaySlide[] }) {
  const track = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);

  const update = useCallback(() => {
    const element = track.current;
    const first = element?.firstElementChild as HTMLElement | null;
    if (!element || !first) return;
    const step = first.getBoundingClientRect().width + 20;
    const max = element.scrollWidth - element.clientWidth;
    const next =
      element.scrollLeft >= max - 4 ? slides.length - 1 : Math.round(element.scrollLeft / step);
    setIndex(Math.min(slides.length - 1, Math.max(0, next)));
  }, [slides.length]);

  useEffect(() => {
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [update]);

  function go(direction: -1 | 1) {
    const element = track.current;
    const first = element?.firstElementChild as HTMLElement | null;
    if (!element || !first) return;
    element.scrollBy({ left: direction * (first.getBoundingClientRect().width + 20) });
  }

  return (
    <div role="group" aria-roledescription="carousel" aria-label="A day with Jostel">
      <div className="mb-5 flex items-center justify-between gap-4">
        <p className="text-sm text-[var(--ld-muted)]" aria-live="polite">
          {index + 1} of {slides.length}
        </p>
        <div className="flex items-center gap-4">
          <ol aria-hidden="true" className="hidden items-center gap-2 sm:flex">
            {slides.map((slide, position) => (
              <li
                key={slide.id}
                className={cn(
                  "size-2 rounded-full",
                  position === index
                    ? "bg-[var(--ld-brass)]"
                    : "border border-[var(--ld-muted)] bg-transparent",
                )}
              />
            ))}
          </ol>
          <div className="flex gap-2">
            <button
              type="button"
              className={BUTTON}
              onClick={() => go(-1)}
              disabled={index === 0}
              aria-label="Previous slide"
            >
              <ChevronLeft aria-hidden="true" className="size-5" />
            </button>
            <button
              type="button"
              className={BUTTON}
              onClick={() => go(1)}
              disabled={index === slides.length - 1}
              aria-label="Next slide"
            >
              <ChevronRight aria-hidden="true" className="size-5" />
            </button>
          </div>
        </div>
      </div>
      <div
        ref={track}
        tabIndex={0}
        role="group"
        aria-label="A day with Jostel, scroll sideways"
        onScroll={update}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") go(1);
          else if (event.key === "ArrowLeft") go(-1);
          else return;
          event.preventDefault();
        }}
        className="ld-track"
      >
        {slides.map((slide, position) => (
          <article
            key={slide.id}
            role="group"
            aria-roledescription="slide"
            aria-label={`${position + 1} of ${slides.length}: ${slide.role}`}
            className="ld-slide flex flex-col overflow-hidden rounded-[24px] border border-[var(--ld-line)] bg-[var(--ld-bg)]"
          >
            {/* One fixed height for every panel, so the text below starts on one line. */}
            <div className="flex h-[26rem] items-center justify-center border-b border-[var(--ld-line)] bg-[var(--ld-mint)] p-5 text-[var(--ld-mint-fg)]">
              {slide.panel}
            </div>
            <div className="flex flex-1 flex-col p-6">
              <p className="text-sm font-medium text-[var(--ld-muted)]">{slide.role}</p>
              <h3 className="mt-1.5 font-heading text-2xl leading-snug font-semibold">
                {slide.title}
              </h3>
              <p className="mt-2 text-base leading-relaxed text-[var(--ld-muted)]">{slide.text}</p>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
