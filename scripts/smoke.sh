#!/usr/bin/env bash
# Packs flarestat, installs the tarball into a throwaway prefix, and checks the installed command
# with no credentials. It never needs a token and never calls Cloudflare.
set -euo pipefail

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

npm pack --pack-destination "$work" --silent >/dev/null
npm install --global --prefix "$work/global" "$work"/flarestat-*.tgz --silent
bin="$work/global/bin/flarestat"

fail() { echo "smoke: $1" >&2; exit 1; }

"$bin" --help | grep -q "summary" || fail "--help does not list summary"

set +e
"$bin" summary --days 3 --from 2026-01-01 --json >"$work/usage.json"
usage=$?
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID HOME="$work" XDG_CONFIG_HOME="$work/config" \
  "$bin" summary --json >"$work/auth.json"
auth=$?
set -e

[ "$usage" -eq 2 ] || fail "--days with --from exited $usage, want 2"
grep -q '"code":"usage"' "$work/usage.json" || fail "usage failure is not JSON with code usage"
[ "$auth" -eq 3 ] || fail "missing token exited $auth, want 3"
grep -q '"code":"auth"' "$work/auth.json" || fail "auth failure is not JSON with code auth"

echo "smoke: ok, installed package runs ($("$bin" --help | head -1))"
