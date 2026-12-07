#!/usr/bin/env bash
# Smoke test a deployed environment (AC18):  scripts/smoke.sh https://main.<app>.amplifyapp.com
# Health 200, ready 200 (database reached over verified TLS), X-Request-ID and the security
# headers on a page, a route and a 404, and the landing page renders. Exit 1 on any failure.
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

if [ $fail -eq 0 ]; then echo "smoke: GREEN"; else echo "smoke: RED"; fi
exit $fail
