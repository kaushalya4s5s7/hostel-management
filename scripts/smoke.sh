#!/usr/bin/env bash
# Smoke test a deployed environment (foundation AC18, release AC10):
#   scripts/smoke.sh https://main.<app>.amplifyapp.com
# Health 200; ready 200 with the database (over verified TLS) and file storage ok; X-Request-ID
# and the security headers on a page, a route and a 404; the landing page renders; the job and
# demo-reset routes refuse a call without their bearer (401) and another method (405); /sign-in
# shows the demo buttons; a signed-out /o/demo-hostels redirects to sign-in.
# Reads only: nothing is signed in and nothing is written. Exit 1 on any failure.
set -uo pipefail

BASE="${1:?usage: scripts/smoke.sh <base-url>}"
BASE="${BASE%/}"
fail=0
check() { if [ "$2" = "ok" ]; then echo "ok    $1"; else echo "FAIL  $1 ($2)"; fail=1; fi; }

# Prints "<status>\n<headers>" for a GET, following no redirects.
fetch() { curl -sS --max-time 15 -D - -o "$2" -w '%{http_code}' "$BASE$1" 2>/dev/null; }

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

health_headers="$(fetch /api/health "$tmp/health")"
[ "${health_headers: -3}" = "200" ] && grep -q '"status":"ok"' "$tmp/health" \
  && check "GET /api/health → 200 ok" ok || check "GET /api/health → 200 ok" "got ${health_headers: -3}"

ready_headers="$(fetch /api/ready "$tmp/ready")"
[ "${ready_headers: -3}" = "200" ] && grep -q '"database":"ok"' "$tmp/ready" \
  && check "GET /api/ready → 200, database ok" ok \
  || check "GET /api/ready → 200, database ok" "got ${ready_headers: -3}: $(head -c 200 "$tmp/ready")"
grep -q '"storage":"ok"' "$tmp/ready" \
  && check "GET /api/ready → storage ok" ok \
  || check "GET /api/ready → storage ok" "got $(head -c 200 "$tmp/ready")"

for path in / /api/health /smoke-does-not-exist; do
  headers="$(fetch "$path" "$tmp/body" | tr -d '\r' | tr 'A-Z' 'a-z')"
  for name in x-request-id content-security-policy strict-transport-security \
              x-content-type-options referrer-policy x-frame-options permissions-policy; do
    grep -q "^$name: ." <<<"$headers" && check "$path has $name" ok || check "$path has $name" missing
  done
done

# Uploads go from the browser to the document bucket: the CSP must allow it (retro R81).
csp="$(fetch / "$tmp/body" | tr -d '\r' | grep -i '^content-security-policy:')"
grep -Eq "connect-src 'self' https://[a-z0-9.-]+\.s3\.[a-z0-9-]+\.amazonaws\.com" <<<"$csp" \
  && check "CSP lets uploads reach the document bucket" ok \
  || check "CSP lets uploads reach the document bucket" "connect-src has no bucket origin"

page_status="$(fetch / "$tmp/page")"
[ "${page_status: -3}" = "200" ] && grep -q "Know which bed is free" "$tmp/page" \
  && check "landing page renders" ok || check "landing page renders" "got ${page_status: -3}"

notfound_status="$(fetch /smoke-does-not-exist "$tmp/404")"
[ "${notfound_status: -3}" = "404" ] && check "unknown path → 404" ok \
  || check "unknown path → 404" "got ${notfound_status: -3}"

# The scheduler's routes (release AC10): no bearer → 401 and nothing runs; other methods → 405.
status_of() { curl -sS --max-time 15 -o /dev/null -w '%{http_code}' -X "$1" "$BASE$2" 2>/dev/null; }
expect_status() {
  local got; got="$(status_of "$1" "$2")"
  [ "$got" = "$3" ] && check "$1 $2 without a bearer → $3" ok \
    || check "$1 $2 without a bearer → $3" "got $got"
}
expect_status POST /api/jobs/run 401
expect_status GET /api/jobs/run 405
expect_status POST /api/demo/reset 401
expect_status GET /api/demo/reset 405

# The one-click demo (ADR-017): every role's button is on the sign-in page.
signin_status="$(fetch /sign-in "$tmp/signin")"
if [ "${signin_status: -3}" = "200" ]; then
  for role in owner admin warden accountant maintenance resident; do
    grep -q "data-demo-role=\"$role\"" "$tmp/signin" \
      && check "/sign-in offers the demo as $role" ok \
      || check "/sign-in offers the demo as $role" missing
  done
else
  check "/sign-in renders" "got ${signin_status: -3}"
fi

# Signed out, the demo organisation's pages lead to sign-in and show nothing.
org_headers="$(fetch /o/demo-hostels "$tmp/org" | tr -d '\r')"
org_status="${org_headers: -3}"
case "$org_status" in
  302|303|307|308)
    grep -iq '^location: .*/sign-in' <<<"$org_headers" \
      && check "signed-out /o/demo-hostels → sign-in" ok \
      || check "signed-out /o/demo-hostels → sign-in" "redirects elsewhere" ;;
  *) check "signed-out /o/demo-hostels → sign-in" "got $org_status" ;;
esac

if [ $fail -eq 0 ]; then echo "smoke: GREEN"; else echo "smoke: RED"; fi
exit $fail
