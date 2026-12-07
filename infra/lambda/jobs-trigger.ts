/*
 * The scheduler's trigger (release R1, KD80, ADR-023): EventBridge Scheduler invokes this
 * Lambda with `{"path": "/api/jobs/run"}` every five minutes and `{"path": "/api/demo/reset"}`
 * once a night; it POSTs to the application with the job runner's bearer secret.
 *
 * No npm dependencies: global `fetch`, and the AWS SDK that the Lambda Node.js runtime ships.
 * The secret is read once per cold start and never logged. A path outside the allow-list is
 * refused before anything is sent. A non-2xx answer throws, so the invocation counts as an
 * error (the `hostel-jobs-trigger-errors` alarm). One JSON line per call; for the jobs route it
 * carries an embedded metric `Hostel/Jobs` · `Remaining` (the backlog alarm).
 */

export const ALLOWED_PATHS = ["/api/jobs/run", "/api/demo/reset"] as const;
export type AllowedPath = (typeof ALLOWED_PATHS)[number];

export const METRIC_NAMESPACE = "Hostel/Jobs";
export const METRIC_NAME = "Remaining";
/** Under the function's 55 s timeout, so a slow answer is reported and not cut off. */
const REQUEST_TIMEOUT_MS = 50_000;

export interface TriggerDeps {
  /** `TARGET_ORIGIN`: the application's origin, https only. */
  origin: string | undefined;
  /** Reads the bearer secret; called at most once per cold start. */
  readSecret: () => Promise<string>;
  fetch: typeof fetch;
  log: (line: string) => void;
  now: () => number;
}

export interface TriggerResult {
  path: AllowedPath;
  status: number;
  processed: number | null;
  remaining: number | null;
}

function isAllowed(path: unknown): path is AllowedPath {
  return typeof path === "string" && (ALLOWED_PATHS as readonly string[]).includes(path);
}

const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function createHandler(deps: TriggerDeps) {
  let secret: Promise<string> | undefined;
  return async function handler(event: unknown): Promise<TriggerResult> {
    const path = (event as { path?: unknown } | null)?.path;
    if (!isAllowed(path)) {
      throw new Error("jobs-trigger: the path is not allowed");
    }
    const origin = deps.origin ?? "";
    if (!/^https:\/\/[a-z0-9.-]+$/i.test(origin)) {
      throw new Error("jobs-trigger: TARGET_ORIGIN must be an https origin");
    }
    secret ??= deps.readSecret();
    let bearer: string;
    try {
      bearer = await secret;
    } catch (error) {
      secret = undefined; // the next invocation reads it again
      throw error;
    }
    if (!bearer) {
      secret = undefined;
      throw new Error("jobs-trigger: the secret is empty");
    }

    const started = deps.now();
    const response = await deps.fetch(`${origin}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}` },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    let body: Record<string, unknown> = {};
    try {
      const parsed: unknown = await response.json();
      if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
    } catch {
      // An error page is not JSON: the status alone is logged.
    }
    const result: TriggerResult = {
      path,
      status: response.status,
      processed: numberOrNull(body.processed),
      remaining: numberOrNull(body.remaining),
    };
    const line: Record<string, unknown> = { ...result, durationMs: deps.now() - started };
    if (path === "/api/jobs/run" && result.remaining !== null) {
      // CloudWatch embedded metric format: the log line is also a metric data point.
      line[METRIC_NAME] = result.remaining;
      line._aws = {
        Timestamp: deps.now(),
        CloudWatchMetrics: [
          {
            Namespace: METRIC_NAMESPACE,
            Dimensions: [[]],
            Metrics: [{ Name: METRIC_NAME, Unit: "Count" }],
          },
        ],
      };
    }
    deps.log(JSON.stringify(line));
    if (response.status < 200 || response.status > 299) {
      throw new Error(`jobs-trigger: ${path} answered ${response.status}`);
    }
    return result;
  };
}

/** The secret from Secrets Manager, through the SDK built into the Lambda runtime. */
async function readSecretFromSecretsManager(): Promise<string> {
  const secretId = process.env.SECRET_ID;
  if (!secretId) throw new Error("jobs-trigger: SECRET_ID is not set");
  // Not a dependency of this repository: the name is resolved in the Lambda runtime only.
  const moduleName = "@aws-sdk/client-secrets-manager";
  const sdk = (await import(moduleName)) as {
    SecretsManagerClient: new (config: object) => { send(command: unknown): Promise<unknown> };
    GetSecretValueCommand: new (input: { SecretId: string }) => unknown;
  };
  const client = new sdk.SecretsManagerClient({});
  const answer = (await client.send(new sdk.GetSecretValueCommand({ SecretId: secretId }))) as {
    SecretString?: string;
  };
  return answer.SecretString ?? "";
}

export const handler = createHandler({
  origin: process.env.TARGET_ORIGIN,
  readSecret: readSecretFromSecretsManager,
  fetch: (input, init) => fetch(input, init),
  log: (line) => console.log(line),
  now: () => Date.now(),
});
