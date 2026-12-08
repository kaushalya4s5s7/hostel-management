#!/usr/bin/env bash
# Copies the job runner secret from AWS Secrets Manager into this repository's GitHub Actions
# secrets (ADR-030), without printing it, then asks for a forced demo reset.
# Run it yourself: scripts/set-job-secret.sh   (needs `aws login` and `gh auth login`)
set -euo pipefail
value="$(aws secretsmanager get-secret-value --region ap-south-1 \
  --secret-id hostel/prod/job-runner-secret --query SecretString --output text)"
[ -n "${value}" ] || { echo "The secret came back empty; nothing was set." >&2; exit 1; }
printf '%s' "${value}" | gh secret set JOB_RUNNER_SECRET
unset value
echo "JOB_RUNNER_SECRET is set."
if [ "${1:-}" = "--reset-demo" ]; then
  gh workflow run jobs.yml -f task=demo-reset-forced
  echo "Forced demo reset requested; see: gh run list --workflow jobs.yml"
fi
