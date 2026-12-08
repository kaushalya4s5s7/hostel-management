#!/usr/bin/env bash
# A timed restore drill (TD19, release AC5): restores the production database to its latest
# restorable time into a second instance, checks the copy over verified TLS against the live
# one, and deletes the copy. Run it yourself; it takes 20 to 40 minutes. The copy is a
# db.t4g.micro for under an hour: a few cents, taken from the account's credits.
#
#   scripts/restore-drill.sh            the whole drill
#   scripts/restore-drill.sh --cleanup  delete a copy and the address rule a stopped drill left
#
# Needs `aws login`. Nothing is restored in place and the live database is only read.
set -euo pipefail

REGION=ap-south-1
SOURCE=hostel-db
COPY=hostel-db-restore-drill
GROUP_NAME=hostel-rds

group_id="$(aws ec2 describe-security-groups --region "${REGION}" \
  --filters "Name=group-name,Values=${GROUP_NAME}" --query 'SecurityGroups[0].GroupId' --output text)"
my_cidr="$(curl -fsS -m 15 https://checkip.amazonaws.com | tr -d '[:space:]')/32"

cleanup() {
  aws ec2 revoke-security-group-ingress --region "${REGION}" --group-id "${group_id}" \
    --protocol tcp --port 5432 --cidr "${my_cidr}" >/dev/null 2>&1 || true
  if aws rds describe-db-instances --region "${REGION}" --db-instance-identifier "${COPY}" >/dev/null 2>&1; then
    aws rds delete-db-instance --region "${REGION}" --db-instance-identifier "${COPY}" \
      --skip-final-snapshot --delete-automated-backups --query 'DBInstance.DBInstanceStatus' --output text || true
    echo "The copy is being deleted."
  fi
}
if [ "${1:-}" = "--cleanup" ]; then
  cleanup
  exit 0
fi
trap cleanup EXIT

started=$(date +%s)
restorable="$(aws rds describe-db-instances --region "${REGION}" --db-instance-identifier "${SOURCE}" \
  --query 'DBInstances[0].LatestRestorableTime' --output text)"
echo "Restoring ${SOURCE} to its latest restorable time (${restorable}) as ${COPY}..."
aws rds restore-db-instance-to-point-in-time --region "${REGION}" \
  --source-db-instance-identifier "${SOURCE}" --target-db-instance-identifier "${COPY}" \
  --use-latest-restorable-time --db-instance-class db.t4g.micro --no-multi-az \
  --publicly-accessible --vpc-security-group-ids "${group_id}" --no-deletion-protection \
  --query 'DBInstance.DBInstanceStatus' --output text
aws rds wait db-instance-available --region "${REGION}" --db-instance-identifier "${COPY}"
restored=$(date +%s)
echo "Available after $(( (restored - started) / 60 )) min $(( (restored - started) % 60 )) s."

host="$(aws rds describe-db-instances --region "${REGION}" --db-instance-identifier "${COPY}" \
  --query 'DBInstances[0].Endpoint.Address' --output text)"
# This machine reads both databases for the check; its address is removed again on exit.
aws ec2 authorize-security-group-ingress --region "${REGION}" --group-id "${group_id}" \
  --ip-permissions "IpProtocol=tcp,FromPort=5432,ToPort=5432,IpRanges=[{CidrIp=${my_cidr},Description=\"Restore drill (temporary)\"}]" \
  --query 'Return' --output text >/dev/null
sleep 10

result=0
aws secretsmanager get-secret-value --region "${REGION}" \
  --secret-id hostel/prod/migration-url --query SecretString --output text |
  node scripts/db/restore-drill-check.ts "${host}" || result=$?

finished=$(date +%s)
echo "Restore: $(( (restored - started) / 60 )) min. Check: $(( finished - restored )) s. Total: $(( (finished - started) / 60 )) min."
[ "${result}" = "0" ] && echo "restore drill: PASSED" || echo "restore drill: FAILED (the figures above differ)"
exit "${result}"
