#!/usr/bin/env bash
# Creates the database, deploys the texting Worker (free plan is enough) and points /sms at it. Safe to re-run.
# Needs CLOUDFLARE_API_TOKEN (Workers Scripts: Edit, D1: Edit) and CLOUDFLARE_ACCOUNT_ID in the environment.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${CLOUDFLARE_API_TOKEN:?Set CLOUDFLARE_API_TOKEN}"
: "${CLOUDFLARE_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID}"
API="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID"
WR="npx --yes wrangler@4"
cf() { curl -sS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H "Content-Type: application/json" "$@"; }
pj() { python3 -c "import sys,json; d=json.load(sys.stdin); $1"; }

ID=$(cf "$API/d1/database?name=everythingshul-sms" | pj "assert d.get('success'), d.get('errors'); print(next((x['uuid'] for x in d['result'] if x['name']=='everythingshul-sms'), ''))")
[ -n "$ID" ] || ID=$(cf -X POST "$API/d1/database" -d '{"name":"everythingshul-sms"}' | pj "assert d.get('success'), d.get('errors'); print(d['result']['uuid'])")
sed -i "s/^database_id = .*/database_id = \"$ID\"/" worker/sms/wrangler.toml
(cd worker/sms && $WR d1 execute everythingshul-sms --remote --file=schema.sql -y && $WR deploy)
SUB=$(cf "$API/workers/subdomain" | pj "print(d['result']['subdomain'])")
URL="https://everythingshul-sms.$SUB.workers.dev"
sed -i "s#^window.SMS_API = .*#window.SMS_API = '$URL';#" sms/config.js
echo "Deployed: $URL"
echo "Incoming-text webhook for SimpleSender: $URL/hook/sms"
