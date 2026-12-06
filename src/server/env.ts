import "server-only";
import { z } from "zod";

/**
 * The one validated configuration module (doc 09 §9.5). Every limit and toggle the code reads
 * comes from here. Each feature adds its variables to the schema and to `.env.example`.
 */
const positiveInt = z.coerce.number().int().positive();

const schema = z
  .object({
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, error: "must be a postgres:// URL" }),
    APP_ENV: z.enum(["development", "test", "production"]).default("development"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    DB_POOL_MAX: positiveInt.default(3),
    PAGE_SIZE: positiveInt.default(20),
    MAX_PAGE_SIZE: positiveInt.default(100),
  })
  .refine((env) => env.PAGE_SIZE <= env.MAX_PAGE_SIZE, {
    path: ["PAGE_SIZE"],
    error: "must not exceed MAX_PAGE_SIZE",
  });

export type Env = z.infer<typeof schema>;

/** The variable names the schema declares; `.env.example` must list exactly these (AC2). */
export const envKeys: readonly string[] = Object.keys(schema.shape);

export class EnvError extends Error {
  override name = "EnvError";
}

/**
 * Parse a variable source. Empty strings count as unset, so a copied `.env.example` fails on
 * the required variables instead of passing blanks. Messages name the variable and the rule,
 * never the value (AC1): a malformed URL may carry a password.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const present = Object.fromEntries(
    envKeys.flatMap((key) => {
      const value = source[key];
      return value === undefined || value === "" ? [] : [[key, value]];
    }),
  );
  const result = schema.safeParse(present);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => {
    const key = issue.path.join(".") || "(root)";
    const rule = key in present ? ruleOf(issue) : "is required";
    return `  ${key}: ${rule}`;
  });
  throw new EnvError(`Invalid environment configuration:\n${problems.join("\n")}`);
}

/**
 * The rule a present value broke. `invalid_type` only reaches here for the numeric variables
 * (a non-number or fractional value); Zod messages used verbatim never echo the input.
 */
function ruleOf(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case "invalid_value":
      return `must be one of ${issue.values.map(String).join(", ")}`;
    case "too_small":
    case "invalid_type":
      return "must be a positive integer";
    case "invalid_format":
    case "custom":
      return issue.message;
    default:
      return "is invalid";
  }
}

let cached: Env | undefined;

/** The process configuration, validated once on first use. */
export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
