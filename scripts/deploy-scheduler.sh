#!/usr/bin/env bash
# The scheduler of the deployed app (ADR-010, ADR-030; release R1–R6): a small Lambda that
# POSTs to the job runner and the demo reset, and two EventBridge Scheduler schedules that
# invoke it. Safe to run again: every step creates the resource or updates it in place.
#
#   scripts/deploy-scheduler.sh            create or update everything
#   scripts/deploy-scheduler.sh --remove   delete the schedules, the function, the roles, the logs
#
# Needs `aws login`. Usage stays inside the Lambda and Scheduler free allowances (about 8,700
# one-second invocations a month); the secret is read once per cold start.
set -euo pipefail

REGION=ap-south-1
FUNCTION=hostel-jobs-trigger
ROLE=hostel-jobs-trigger
INVOKE_ROLE=hostel-scheduler-invoke
GROUP=hostel
LOG_GROUP="/aws/lambda/${FUNCTION}"
ORIGIN=https://main.d1szi60yyemdty.amplifyapp.com
SECRET_ID=hostel/prod/job-runner-secret
RUNTIME=nodejs22.x

account="$(aws sts get-caller-identity --query Account --output text)"
function_arn="arn:aws:lambda:${REGION}:${account}:function:${FUNCTION}"
quiet() { "$@" >/dev/null 2>&1; }

if [ "${1:-}" = "--remove" ]; then
  for name in hostel-jobs-run hostel-demo-reset; do
    quiet aws scheduler delete-schedule --region "${REGION}" --group-name "${GROUP}" --name "${name}" || true
  done
  quiet aws scheduler delete-schedule-group --region "${REGION}" --name "${GROUP}" || true
  quiet aws lambda delete-function --region "${REGION}" --function-name "${FUNCTION}" || true
  quiet aws logs delete-log-group --region "${REGION}" --log-group-name "${LOG_GROUP}" || true
  quiet aws iam delete-role-policy --role-name "${ROLE}" --policy-name read-secret-and-log || true
  quiet aws iam delete-role --role-name "${ROLE}" || true
  quiet aws iam delete-role-policy --role-name "${INVOKE_ROLE}" --policy-name invoke-trigger || true
  quiet aws iam delete-role --role-name "${INVOKE_ROLE}" || true
  quiet aws cloudwatch delete-alarms --region "${REGION}" \
    --alarm-names hostel-jobs-trigger-errors hostel-jobs-trigger-silent || true
  echo "The scheduler is removed."
  exit 0
fi

# 1. The handler, transpiled (no dependencies) and zipped.
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
pnpm exec tsc infra/lambda/jobs-trigger.ts --outDir "${work}" --module esnext --target es2022 \
  --moduleResolution bundler --skipLibCheck
mv "${work}/jobs-trigger.js" "${work}/index.mjs"
(cd "${work}" && zip -q function.zip index.mjs)

# 2. The log group (7 days) and the function's role: one secret, its own logs.
quiet aws logs create-log-group --region "${REGION}" --log-group-name "${LOG_GROUP}" || true
aws logs put-retention-policy --region "${REGION}" --log-group-name "${LOG_GROUP}" --retention-in-days 7
quiet aws iam create-role --role-name "${ROLE}" --assume-role-policy-document \
  '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' || true
aws iam put-role-policy --role-name "${ROLE}" --policy-name read-secret-and-log --policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"secretsmanager:GetSecretValue\",\"Resource\":\"arn:aws:secretsmanager:${REGION}:${account}:secret:${SECRET_ID}-*\"},{\"Effect\":\"Allow\",\"Action\":[\"logs:CreateLogStream\",\"logs:PutLogEvents\"],\"Resource\":\"arn:aws:logs:${REGION}:${account}:log-group:${LOG_GROUP}:*\"}]}"

# 3. The function. A role made a moment ago is not assumable at once: retry the create.
environment="Variables={TARGET_ORIGIN=${ORIGIN},SECRET_ID=${SECRET_ID}}"
if quiet aws lambda get-function --region "${REGION}" --function-name "${FUNCTION}"; then
  quiet aws lambda update-function-code --region "${REGION}" --function-name "${FUNCTION}" \
    --zip-file "fileb://${work}/function.zip"
  aws lambda wait function-updated --region "${REGION}" --function-name "${FUNCTION}"
  quiet aws lambda update-function-configuration --region "${REGION}" --function-name "${FUNCTION}" \
    --runtime "${RUNTIME}" --handler index.handler --memory-size 128 --timeout 55 \
    --environment "${environment}"
else
  for attempt in 1 2 3 4 5 6; do
    if quiet aws lambda create-function --region "${REGION}" --function-name "${FUNCTION}" \
      --runtime "${RUNTIME}" --architectures arm64 --handler index.handler --memory-size 128 \
      --timeout 55 --role "arn:aws:iam::${account}:role/${ROLE}" \
      --environment "${environment}" --zip-file "fileb://${work}/function.zip"; then
      break
    fi
    [ "${attempt}" -lt 6 ] || { echo "The function could not be created." >&2; exit 1; }
    sleep 5
  done
fi
aws lambda wait function-active-v2 --region "${REGION}" --function-name "${FUNCTION}"

# 4. The role EventBridge Scheduler assumes: it may invoke this one function, from this account.
quiet aws iam create-role --role-name "${INVOKE_ROLE}" --assume-role-policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":{\"Service\":\"scheduler.amazonaws.com\"},\"Action\":\"sts:AssumeRole\",\"Condition\":{\"StringEquals\":{\"aws:SourceAccount\":\"${account}\"}}}]}" || true
aws iam put-role-policy --role-name "${INVOKE_ROLE}" --policy-name invoke-trigger --policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"lambda:InvokeFunction\",\"Resource\":\"${function_arn}\"}]}"

# 5. The two schedules: the job runner every 5 minutes (no retry: the next tick is the retry),
#    the demo reset at 21:30 UTC (03:00 IST) with two retries.
quiet aws scheduler create-schedule-group --region "${REGION}" --name "${GROUP}" || true
schedule() {
  local name="$1" expression="$2" path="$3" retries="$4" verb=create-schedule
  quiet aws scheduler get-schedule --region "${REGION}" --group-name "${GROUP}" --name "${name}" && verb=update-schedule
  local target="{\"Arn\":\"${function_arn}\",\"RoleArn\":\"arn:aws:iam::${account}:role/${INVOKE_ROLE}\",\"Input\":\"{\\\"path\\\":\\\"${path}\\\"}\",\"RetryPolicy\":{\"MaximumRetryAttempts\":${retries}}}"
  for attempt in 1 2 3 4 5 6; do
    if quiet aws scheduler "${verb}" --region "${REGION}" --group-name "${GROUP}" --name "${name}" \
      --schedule-expression "${expression}" --schedule-expression-timezone UTC \
      --flexible-time-window Mode=OFF --state ENABLED --target "${target}"; then
      return 0
    fi
    sleep 5
  done
  echo "The schedule ${name} could not be written." >&2
  return 1
}
schedule hostel-jobs-run "rate(5 minutes)" /api/jobs/run 0
schedule hostel-demo-reset "cron(30 21 * * ? *)" /api/demo/reset 2

# 6. Alerts (free: within 10 alarms and 1,000 emails a month). One topic; an address is
#    subscribed by hand and never written here:
#      aws sns subscribe --region ap-south-1 --protocol email \
#        --topic-arn arn:aws:sns:ap-south-1:<account>:hostel-alerts --notification-endpoint <address>
#    hostel-jobs-trigger-errors: the app or database answered badly three ticks in a row.
#    hostel-jobs-trigger-silent: no invocation in 15 minutes, so the schedule itself stopped.
topic_arn="$(aws sns create-topic --region "${REGION}" --name hostel-alerts --query TopicArn --output text)"
aws cloudwatch put-metric-alarm --region "${REGION}" --alarm-name hostel-jobs-trigger-errors \
  --alarm-description "The job trigger failed in 3 of 3 five-minute periods: the app or the database is down." \
  --namespace AWS/Lambda --metric-name Errors --dimensions "Name=FunctionName,Value=${FUNCTION}" \
  --statistic Sum --period 300 --evaluation-periods 3 --datapoints-to-alarm 3 \
  --threshold 1 --comparison-operator GreaterThanOrEqualToThreshold \
  --treat-missing-data notBreaching --alarm-actions "${topic_arn}" --ok-actions "${topic_arn}"
aws cloudwatch put-metric-alarm --region "${REGION}" --alarm-name hostel-jobs-trigger-silent \
  --alarm-description "The job trigger was not invoked for 15 minutes: the schedule stopped." \
  --namespace AWS/Lambda --metric-name Invocations --dimensions "Name=FunctionName,Value=${FUNCTION}" \
  --statistic Sum --period 300 --evaluation-periods 3 --datapoints-to-alarm 3 \
  --threshold 1 --comparison-operator LessThanThreshold \
  --treat-missing-data breaching --alarm-actions "${topic_arn}" --ok-actions "${topic_arn}"

echo "The scheduler is deployed: ${FUNCTION}, hostel-jobs-run (5 minutes), hostel-demo-reset (03:00 IST)."
