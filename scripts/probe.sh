#!/usr/bin/env bash
# Raw reference probe: one GraphQL request with curl, no cfwa code involved.
# Usage: scripts/probe.sh <from> <to> [graphql-dimension]
# Prints one line per row: key, views, visits, interval. The totals row has the key "-".
# Bots are excluded and the whole account is covered, as in the dashboard.
{ set +x; } 2>/dev/null # never trace this script: it expands the token
set -euo pipefail

usage() { echo "usage: $0 <from> <to> [graphql-dimension], instants like 2026-09-21T00:00:00Z" >&2; exit 2; }
[[ $# -eq 2 || $# -eq 3 ]] || usage
from=$1 to=$2 dim=${3-}
instant='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
[[ $from =~ $instant && $to =~ $instant ]] || usage
[[ -z $dim || $dim =~ ^[A-Za-z]+$ ]] || usage

# A variable already in the environment wins. The file fills only what is missing.
token=${CLOUDFLARE_API_TOKEN-} account=${CLOUDFLARE_ACCOUNT_ID-}
env_file="${XDG_CONFIG_HOME:-$HOME/.config}/cf-web-analytics/.env"
if [[ -z $token || -z $account ]] && [[ -f $env_file ]]; then
  . "$env_file"
  token=${token:-${CLOUDFLARE_API_TOKEN-}} account=${account:-${CLOUDFLARE_ACCOUNT_ID-}}
fi
[[ -n $token ]] || { echo "CLOUDFLARE_API_TOKEN is not set and not in $env_file" >&2; exit 3; }
[[ -n $account ]] || { echo "CLOUDFLARE_ACCOUNT_ID is not set and not in $env_file" >&2; exit 3; }

if [[ -n $dim ]]; then
  select="limit:10,orderBy:[count_DESC],"
  fields="count sum{visits} avg{sampleInterval} dimensions{key:$dim}"
else
  select="limit:1,"
  fields="count sum{visits} avg{sampleInterval}"
fi
query="query(\$a:String!,\$s:Time!,\$e:Time!){viewer{accounts(filter:{accountTag:\$a}){rows:rumPageloadEventsAdaptiveGroups(${select}filter:{datetime_geq:\$s,datetime_lt:\$e,bot:0}){$fields}}}}"
body=$(printf '{"query":"%s","variables":{"a":"%s","s":"%s","e":"%s"}}' "$query" "$account" "$from" "$to")

# The token reaches curl as a config line on stdin, never as an argument.
printf 'header = "Authorization: Bearer %s"\n' "$token" |
  curl -sS -m 30 -K - -H 'Content-Type: application/json' --data-binary "$body" \
    https://api.cloudflare.com/client/v4/graphql |
  python3 -I -c '
import json, sys
d = json.load(sys.stdin)
if d.get("errors") or not d.get("data"):
    for e in d.get("errors") or [{"message": "response has no data"}]:
        code = (e.get("extensions") or {}).get("code") or e.get("code")
        print("error:", code, e.get("message"), file=sys.stderr)
    sys.exit(1)
rows = d["data"]["viewer"]["accounts"][0]["rows"]
if not rows:
    print("no rows", file=sys.stderr)
for r in rows:
    key = r["dimensions"]["key"] if "dimensions" in r else "-"
    interval = ("%.2f" % r["avg"]["sampleInterval"]).rstrip("0").rstrip(".")
    print(key if key != "" else "\"\"", r["count"], r["sum"]["visits"], interval)
'
