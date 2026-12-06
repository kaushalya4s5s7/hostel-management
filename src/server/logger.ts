import "server-only";
import { headers } from "next/headers";
import pino, { type DestinationStream, type Logger } from "pino";
import { REQUEST_ID_HEADER } from "@/lib/request-id";
import { env } from "./env";

export type { Logger };

/** Field names never written to logs, at any depth up to 3 (doc 06 §6.6, N12). */
const SENSITIVE_FIELDS = [
  "password",
  "token",
  "secret",
  "authorization",
  "cookie",
  "email",
  "phone",
] as const;

const REDACT_PATHS = SENSITIVE_FIELDS.flatMap((field) => [field, `*.${field}`, `*.*.${field}`]);

export const REDACTED = "[redacted]";

/**
 * A JSON-lines logger: `level` as a label, ISO `time`, `message`, plus bound fields such as
 * `requestId` and `reason`. CloudWatch ingests stdout line by line.
 */
export function createLogger(options: { level: string; destination?: DestinationStream }): Logger {
  return pino(
    {
      level: options.level,
      base: undefined,
      messageKey: "message",
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      serializers: { err: pino.stdSerializers.err },
      redact: { paths: REDACT_PATHS, censor: REDACTED },
    },
    options.destination,
  );
}

let base: Logger | undefined;

/** The process logger, at `LOG_LEVEL`. */
export function logger(): Logger {
  base ??= createLogger({ level: env().LOG_LEVEL });
  return base;
}

/**
 * The logger for the current request, bound to the id `src/proxy.ts` forwarded. Outside a
 * request (jobs, scripts) `headers()` throws; then the parent logger is returned unchanged.
 */
export async function requestLogger(parent: Logger = logger()): Promise<Logger> {
  try {
    const requestId = (await headers()).get(REQUEST_ID_HEADER);
    return requestId ? parent.child({ requestId }) : parent;
  } catch {
    return parent;
  }
}
