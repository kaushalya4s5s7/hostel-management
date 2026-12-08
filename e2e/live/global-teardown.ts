/**
 * The live suite's last step (review-round-1 AC3): its journeys write residents, tickets,
 * payments and notices into the shared demo organisation, so it ends with a forced demo reset.
 * The reset needs the job secret (`JOB_RUNNER_SECRET` in the environment, never in a file of
 * this repository). Without it the suite still runs and says what it left behind.
 */
export default async function globalTeardown(): Promise<void> {
  const base = process.env.E2E_BASE_URL?.replace(/\/$/, "");
  const secret = process.env.JOB_RUNNER_SECRET;
  if (!base) return;
  if (!secret) {
    console.log(
      "\nDemo NOT reset: JOB_RUNNER_SECRET is not set, so this run's records stay in the demo " +
        "until the nightly reset.",
    );
    return;
  }
  const response = await fetch(`${base}/api/demo/reset?force=1`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}` },
  });
  if (response.status !== 200) {
    throw new Error(`Demo reset answered ${response.status}; this run's records are still there.`);
  }
  console.log("\nDemo reset: this run's records are gone.");
}
