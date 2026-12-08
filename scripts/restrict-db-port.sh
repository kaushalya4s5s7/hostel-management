#!/usr/bin/env bash
# Narrows the database's port 5432 from the whole internet to AWS's published EC2 address ranges
# for ap-south-1 (TD1, review-round-1 AC16). Amplify's compute and build connect from those
# ranges and have no fixed addresses; nothing else needs the port. Free: security group rules.
#
#   scripts/restrict-db-port.sh                 allow the current ranges, remove 0.0.0.0/0 and
#                                               ranges AWS no longer publishes; run it again to
#                                               refresh (AWS adds ranges a few times a year)
#   scripts/restrict-db-port.sh --allow <cidr>  also allow one address (your own, for a script
#                                               run from a laptop), e.g. --allow 203.0.113.7/32
#   scripts/restrict-db-port.sh --open          back to 0.0.0.0/0 (the rollback)
#
# Needs `aws login`. After a change it checks the site's readiness and rolls back if it fails.
set -euo pipefail

REGION=ap-south-1
GROUP_NAME=hostel-rds
PORT=5432
READY_URL=https://main.d1szi60yyemdty.amplifyapp.com/api/ready
RANGES_URL=https://ip-ranges.amazonaws.com/ip-ranges.json
AWS_NOTE="AWS EC2 ${REGION} (Amplify compute and build)"

group_id="$(aws ec2 describe-security-groups --region "${REGION}" \
  --filters "Name=group-name,Values=${GROUP_NAME}" --query 'SecurityGroups[0].GroupId' --output text)"
[ "${group_id}" != "None" ] || { echo "Security group ${GROUP_NAME} not found." >&2; exit 1; }

current() { # the CIDRs allowed on the port now, one per line, with their description after a tab
  aws ec2 describe-security-groups --region "${REGION}" --group-ids "${group_id}" \
    --query "SecurityGroups[0].IpPermissions[?FromPort==\`${PORT}\`].IpRanges[][CidrIp,Description]" \
    --output text
}
allow() { # cidr, description
  aws ec2 authorize-security-group-ingress --region "${REGION}" --group-id "${group_id}" \
    --ip-permissions "IpProtocol=tcp,FromPort=${PORT},ToPort=${PORT},IpRanges=[{CidrIp=$1,Description=\"$2\"}]" \
    --query 'Return' --output text >/dev/null
}
revoke() { # cidr
  aws ec2 revoke-security-group-ingress --region "${REGION}" --group-id "${group_id}" \
    --protocol tcp --port "${PORT}" --cidr "$1" --query 'Return' --output text >/dev/null
}
has() { current | cut -f1 | grep -qxF "$1"; }
ready() { [ "$(curl -s -o /dev/null -m 20 -w '%{http_code}' "${READY_URL}")" = "200" ]; }

open_again() {
  has 0.0.0.0/0 || allow 0.0.0.0/0 "Open (rollback)"
  echo "Port ${PORT} is open to 0.0.0.0/0 again."
}

case "${1:-}" in
  --open)
    open_again
    exit 0
    ;;
  --allow)
    [[ "${2:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$ ]] || { echo "Give a CIDR, e.g. 203.0.113.7/32" >&2; exit 2; }
    has "$2" || allow "$2" "Allowed by hand"
    echo "$2 may reach port ${PORT}."
    exit 0
    ;;
  "") ;;
  *)
    echo "Unknown argument: $1" >&2
    exit 2
    ;;
esac

wanted="$(curl -fsS -m 30 "${RANGES_URL}" | REGION="${REGION}" python3 -c '
import json, os, sys
prefixes = json.load(sys.stdin)["prefixes"]
print("\n".join(sorted({p["ip_prefix"] for p in prefixes
                        if p["region"] == os.environ["REGION"] and p["service"] == "EC2"})))')"
count="$(printf '%s\n' "${wanted}" | grep -c .)"
# A security group holds 60 inbound rules by default; stop before a half-written rule set.
if [ "${count}" -lt 10 ] || [ "${count}" -gt 58 ]; then
  echo "AWS publishes ${count} ranges for ${REGION}: outside what this script handles (10 to 58). Nothing changed." >&2
  exit 1
fi

ready || { echo "The site is not ready before the change. Nothing changed." >&2; exit 1; }

while IFS= read -r cidr; do
  has "${cidr}" || allow "${cidr}" "${AWS_NOTE}"
done <<<"${wanted}"
# Remove the open rule and the AWS ranges that are no longer published; keep hand-allowed ones.
while IFS=$'\t' read -r cidr note; do
  [ -n "${cidr}" ] || continue
  if [ "${cidr}" = "0.0.0.0/0" ] || { [ "${note}" = "${AWS_NOTE}" ] && ! grep -qxF "${cidr}" <<<"${wanted}"; }; then
    revoke "${cidr}"
  fi
done <<<"$(current)"
echo "Port ${PORT} allows ${count} AWS ${REGION} ranges. Checking the site for 3 minutes..."

# New connections are what the rule affects: a failing readiness check rolls the change back.
for attempt in $(seq 1 18); do
  if ! ready; then
    sleep 5
    if ! ready; then
      echo "The site stopped answering ready (check ${attempt})." >&2
      open_again
      exit 1
    fi
  fi
  sleep 10
done
echo "The site stayed ready. Port ${PORT} is no longer open to the internet."
