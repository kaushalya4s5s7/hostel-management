/**
 * A staff member's property scope in words. A plain module, not a client component file: the
 * Staff page (a server component) and the scope dialog (a client component) both call it, and
 * a server component cannot call a function exported from a "use client" file.
 */
export function scopeLabel(allProperties: boolean, propertyIds: readonly string[]): string {
  if (allProperties) return "All properties";
  if (propertyIds.length === 0) return "No properties";
  return propertyIds.length === 1 ? "1 property" : `${propertyIds.length} properties`;
}
