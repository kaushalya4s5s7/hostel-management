/** The types a document may have (PDF, JPEG, PNG, WebP) and the bytes each must start with. */
export const ALLOWED_CONTENT_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export type AllowedContentType = (typeof ALLOWED_CONTENT_TYPES)[number];

/** How many leading bytes `matchesContentType` needs. */
export const MAGIC_BYTES = 12;

export function isAllowedContentType(value: string): value is AllowedContentType {
  return (ALLOWED_CONTENT_TYPES as readonly string[]).includes(value);
}

const startsWith = (head: Uint8Array, bytes: readonly number[], at = 0) =>
  bytes.every((byte, index) => head[at + index] === byte);

/**
 * Whether the first bytes of a file match the type it was declared as (the magic number), so a
 * `.png` that is really HTML is refused. The declared type alone proves nothing.
 */
export function matchesContentType(head: Uint8Array, contentType: AllowedContentType): boolean {
  switch (contentType) {
    case "application/pdf":
      return startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
    case "image/jpeg":
      return startsWith(head, [0xff, 0xd8, 0xff]);
    case "image/png":
      return startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/webp":
      // "RIFF" <size> "WEBP"
      return (
        startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8)
      );
  }
}
