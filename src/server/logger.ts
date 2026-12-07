import "server-only";
import pino, { type DestinationStream, type Logger } from "pino";
import { redact } from "@/lib/redact";
import { env } from "./env";
import { currentRequestId } from "./request-context";

export type { Logger };

export { REDACTED } from "@/lib/redact";

/**
 * A JSON-lines logger: `level` as a label, ISO `time`, `message`, plus bound fields such as
 * `requestId` and `reason`. CloudWatch ingests stdout line by line.
 */
export function createLogger(options: { level: string; destination?: DestinationStream }): Logger {
  const root = pino(
    {
      level: options.level,
      base: undefined,
      messageKey: "message",
      // `redact()` (below) already turned errors into plain, sanitised objects. pino's default
      // `err` serializer would rebuild them, renaming the type "Object" and folding each cause's
      // message and stack into the outer one.
      serializers: { err: (value: unknown) => value },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: {
        level: (label) => ({ level: label }),
        // Every logged object passes through `redact()` (AC6): sensitive names at any case
        // and depth, errors under any key kept with message and stack.
        log: (object) => redact(object) as Record<string, unknown>,
      },
    },
    options.destination,
  );
  // pino resets the bindings formatter on each child, so child bindings are redacted here.
  // Children are prototype copies of `root`, so grandchildren inherit this wrapper.
  const pinoChild = root.child;
  root.child = function (this: Logger, bindings, childOptions) {
    return pinoChild.call(this, redact(bindings) as typeof bindings, childOptions);
  } as typeof root.child;
  return root;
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
  const requestId = await currentRequestId();
  return requestId ? parent.child({ requestId }) : parent;
}
