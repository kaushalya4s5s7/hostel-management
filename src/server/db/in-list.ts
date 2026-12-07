import "server-only";
import { sql, type SQL } from "drizzle-orm";

/**
 * `column in (…)` with every value bound as its own parameter (drizzle spreads a JS array into
 * a parenthesised list, which `= any(…)` can't take). An empty list matches nothing.
 */
export function inList(column: SQL, values: readonly string[]): SQL {
  if (values.length === 0) return sql`false`;
  return sql`${column} in (${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )})`;
}
