#!/usr/bin/env bash
# Razorpay test mode on the deployed app (ADR-031). Run it yourself; nothing is printed.
#
#   scripts/set-razorpay-keys.sh            ask for the two test keys, store them in Parameter
#                                           Store (SecureString, free), let the Amplify build
#                                           role read them, and copy the webhook secret to the
#                                           clipboard for the Razorpay dashboard
#   scripts/set-razorpay-keys.sh --switch   set the Amplify variable PAYMENT_PROVIDER=razorpay
#                                           and start a deployment
#   scripts/set-razorpay-keys.sh --back     set it to simulated again and start a deployment
#   scripts/set-razorpay-keys.sh --copy-secret   put the webhook secret on the clipboard again
#
# Needs `aws login`. Costs nothing: two standard parameters and one inline role policy.
set -euo pipefail

REGION=ap-south-1
APP_ID=d1szi60yyemdty
BRANCH=main
ROLE=hostel-amplify-service
ID_PARAM=/hostel/prod/razorpay-key-id
SECRET_PARAM=/hostel/prod/razorpay-key-secret
WEBHOOK_URL="https://${BRANCH}.${APP_ID}.amplifyapp.com/api/webhooks/payments/razorpay"

set_provider() {
  local provider="$1" current merged
  current="$(aws amplify get-app --region "${REGION}" --app-id "${APP_ID}" \
    --query 'app.environmentVariables' --output json)"
  merged="$(PROVIDER="${provider}" python3 -c '
import json, os, sys
variables = json.load(sys.stdin) or {}
variables["PAYMENT_PROVIDER"] = os.environ["PROVIDER"]
print(json.dumps(variables))' <<<"${current}")"
  aws amplify update-app --region "${REGION}" --app-id "${APP_ID}" \
    --environment-variables "${merged}" --query 'app.name' --output text >/dev/null
  aws amplify start-job --region "${REGION}" --app-id "${APP_ID}" --branch-name "${BRANCH}" \
    --job-type RELEASE --query 'jobSummary.jobId' --output text
  echo "PAYMENT_PROVIDER=${provider}; the deployment above has started."
}

case "${1:-}" in
  --switch)
    aws ssm get-parameter --region "${REGION}" --name "${ID_PARAM}" --query 'Parameter.Name' \
      --output text >/dev/null || { echo "Store the keys first: run this script with no argument." >&2; exit 1; }
    set_provider razorpay
    exit 0
    ;;
  --back)
    set_provider simulated
    exit 0
    ;;
  --copy-secret)
    aws secretsmanager get-secret-value --region "${REGION}" \
      --secret-id hostel/prod/payment-webhook-secret --query SecretString --output text | tr -d '\n' | pbcopy
    echo "The webhook secret is on your clipboard. Paste it into the webhook's Secret field at once."
    exit 0
    ;;
  "") ;;
  *)
    echo "Unknown argument: $1" >&2
    exit 2
    ;;
esac

[ -t 0 ] || { echo "Run this in a terminal window: it asks you to type the keys." >&2; exit 1; }
read -r -p "Razorpay test key id (rzp_test_…): " key_id
[[ "${key_id}" =~ ^rzp_test_[A-Za-z0-9]+$ ]] || { echo "Not a test key id; nothing was stored." >&2; exit 1; }
read -r -s -p "Razorpay test key secret (hidden): " key_secret
echo
[[ "${key_secret}" =~ ^[^[:space:]]+$ ]] || { echo "The secret is empty or has a space; nothing was stored." >&2; exit 1; }

aws ssm put-parameter --region "${REGION}" --name "${ID_PARAM}" --type SecureString \
  --overwrite --value "${key_id}" --query 'Version' --output text >/dev/null
aws ssm put-parameter --region "${REGION}" --name "${SECRET_PARAM}" --type SecureString \
  --overwrite --value "${key_secret}" --query 'Version' --output text >/dev/null
unset key_id key_secret
echo "The two keys are stored in Parameter Store."

account="$(aws sts get-caller-identity --query Account --output text)"
aws iam put-role-policy --role-name "${ROLE}" --policy-name hostel-amplify-razorpay-keys \
  --policy-document "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"ReadRazorpayTestKeys\",\"Effect\":\"Allow\",\"Action\":\"ssm:GetParameter\",\"Resource\":[\"arn:aws:ssm:${REGION}:${account}:parameter${ID_PARAM}\",\"arn:aws:ssm:${REGION}:${account}:parameter${SECRET_PARAM}\"]}]}"
echo "The build role ${ROLE} can read them."

aws secretsmanager get-secret-value --region "${REGION}" \
  --secret-id hostel/prod/payment-webhook-secret --query SecretString --output text | tr -d '\n' | pbcopy
cat <<EOF

The webhook secret is on your clipboard. In the Razorpay dashboard (Test mode):
  Account & Settings > Webhooks > Add new webhook
    URL:     ${WEBHOOK_URL}
    Secret:  paste
    Events:  payment_link.paid, payment_link.expired, payment_link.cancelled,
             payment.failed, refund.processed, payment.dispute.lost
Then run:  scripts/set-razorpay-keys.sh --switch
EOF
