"use client";

import { useEffect } from "react";

/**
 * Reveals `[data-reveal]` elements once as they scroll into view. The server HTML has no hidden
 * state: the hidden class is added here after mount, so without JavaScript (or with reduced
 * motion) everything stays visible.
 */
export function RevealOnScroll() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (!("IntersectionObserver" in window)) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("ld-in");
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.05 },
    );

    for (const element of document.querySelectorAll("[data-reveal]")) {
      if (element.getBoundingClientRect().top < window.innerHeight) continue; // already on screen
      element.classList.add("ld-pre");
      observer.observe(element);
    }
    return () => observer.disconnect();
  }, []);

  return null;
}
