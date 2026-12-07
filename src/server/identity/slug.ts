/**
 * Organisation slugs (ADR-021): generated from the name, never edited in Phase 1. Lower-case
 * ASCII letters and digits joined by single hyphens (the `organizations_slug_format` check).
 */
const MAX_LENGTH = 48;
const FALLBACK = "org";

export function slugFromName(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_LENGTH)
    .replace(/-+$/, "");
  return slug === "" ? FALLBACK : slug;
}

/**
 * The base slug if it is free, otherwise `base-N` with N one more than the highest suffix
 * taken (starting at 2). `taken` holds the slugs that already exist with this base.
 */
export function nextFreeSlug(base: string, taken: readonly string[]): string {
  const suffix = new RegExp(`^${base}-([1-9][0-9]*)$`);
  let highest = 0;
  for (const slug of taken) {
    if (slug === base) highest = Math.max(highest, 1);
    const match = suffix.exec(slug);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return highest === 0 ? base : `${base}-${Math.max(highest + 1, 2)}`;
}
