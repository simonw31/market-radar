#!/usr/bin/env bash
# Runs one administration function on the database, without ever showing its key.
#
#   ./ops/run.sh sources:declare '{"keys":["ca-cib"],"status":"ok"}'
set -euo pipefail
cd "$(dirname "$0")/.."
. ops/lib.sh

[ $# -ge 1 ] || die "Usage : ./ops/run.sh <module:fonction> '<arguments JSON>'"
require_docker
CONVEX_SELF_HOSTED_URL=http://backend:3210
CONVEX_SELF_HOSTED_ADMIN_KEY=$(docker exec market-radar-convex /convex/generate_admin_key.sh 2>/dev/null | tail -n 1)
[ -n "$CONVEX_SELF_HOSTED_ADMIN_KEY" ] || die "Impossible de générer la clé admin Convex."
export CONVEX_SELF_HOSTED_URL CONVEX_SELF_HOSTED_ADMIN_KEY
ARGS=${2:-}
docker compose run --rm --no-deps -T -e CONVEX_SELF_HOSTED_URL -e CONVEX_SELF_HOSTED_ADMIN_KEY \
  worker npx convex run "$1" "${ARGS:-"{}"}"
