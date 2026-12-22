#!/usr/bin/env bash
# Does a deployed environment work? Usage: scripts/smoke.sh staging|production
#
# staging:    the stacks are complete, one real collection succeeds, the state was written, the site is
#             up behind its password with fresh live files and its tiles, and every source runs once, then
#             the check for late sources, and the replayed speed limits reach the site; with a history, both its jobs run, and what they wrote is new and on
#             the site. Needs the password of the site in SITE_PASSWORD.
# production: the stacks are complete and the schedule is as infra/config.ts says, and if infra/config.ts
#             gives it a site, the site is checked as on staging (with or without a password, as configured).
#             With a history, that reaches to now. It never starts anything: collection may be switched off on purpose.
set -euo pipefail
cd "$(dirname "$0")/.."

env=${1:-}
case "$env" in
  staging | production) ;;
  *)
    echo "usage: scripts/smoke.sh staging|production" >&2
    exit 2
    ;;
esac

name="motorway-signs-$env"
export AWS_REGION=eu-north-1
# Kept from the programs that this script starts.
password=${SITE_PASSWORD:-}
unset SITE_PASSWORD

fail() {
  echo "SMOKE TEST FAILED ($env): $*" >&2
  exit 1
}

answer=$(mktemp)
trap 'rm -f "$answer"' EXIT

# domain, bucket, whether it has a password, the user name and whether it has a history, roadworks and an address for Street Manager; empty when this environment has no site.
account=$(aws sts get-caller-identity --query Account --output text)
site=$(npx tsx --eval "import * as config from './infra/config.ts'; const site = config['$env'].site; console.log(site ? [site.domain, config.names('$env').siteBucket('$account'), site.password, config.SITE_USER, config.hasHistory(config['$env']), config.hasRoadworks(config['$env']), Boolean(site.roadworksReceiver)].join(' ') : '')") ||
  fail "could not read the site from infra/config.ts"
read -r domain bucket locked user history roadworks address <<< "$site"
[ "$locked" != true ] || [ -n "$password" ] || fail "set SITE_PASSWORD to the password of the $env site"

# The login goes to curl on stdin: command lines can be seen by others. base64 needs no quoting, the password might.
auth=()
login=
[ "$locked" != true ] || { auth=(--config -); login=' with the password'; }
get() { # get <path>: the answer goes to $answer
  if [ "$locked" = true ]; then
    printf 'header = "Authorization: Basic %s"\n' "$(printf '%s:%s' "$user" "$password" | base64 --wrap=0)"
  fi | curl --silent --show-error --fail --max-time 20 "${auth[@]}" --output "$answer" "https://$domain$1" ||
    fail "https://$domain$1 could not be read${login}"
}

# seen <key> <field>: one field of a file in the site's bucket, nothing when it is not there
seen() {
  local found
  found=$(aws s3api list-objects-v2 --bucket "$bucket" --prefix "$1" --query "Contents[?Key=='$1'].$2" --output text)
  [ "$found" = None ] || echo "$found"
}
ago() { echo $(($(date +%s) - $(date -d "$1" +%s))); }

# The history: its days are on the site and reach to now; on staging, where the nightly job has just run, its ranking too.
check_history() {
  [ "${history:-}" = true ] || return 0
  local last reached written made
  if [ -z "$(seen history/days.json Size)" ]; then
    made=$(aws cloudformation describe-stacks --stack-name "$name-history" --query 'Stacks[0].CreationTime' --output text)
    [ "$env" = production ] && [ "$(ago "$made")" -lt 1800 ] || fail "history/days.json is not there"
    echo "History: nothing yet, its stack is new. The first run comes within 15 minutes: look then"
    return 0
  fi
  get /history/days.json
  last=$(jq -er .last "$answer" 2> /dev/null) || fail "history/days.json says no time it reaches to"
  reached=$(ago "$last")
  [ "$reached" -le 1800 ] || fail "history/days.json reaches only $reached seconds ago"
  if [ "$env" = production ]; then
    echo "History: reaches $reached seconds ago"
    return 0
  fi
  # When it was written comes from the bucket: the site may give a copy up to an hour old.
  written=$(seen history/areas.json LastModified)
  [ -n "$written" ] || fail "history/areas.json is not there"
  written=$(ago "$written")
  [ "$written" -le 600 ] || fail "history/areas.json was written $written seconds ago"
  get /history/areas.json
  jq -e '.areas | type == "array"' "$answer" > /dev/null || fail "history/areas.json is not a list of stretches"
  echo "History: reaches $reached seconds ago, ranking made $written seconds ago"
}

# The roadworks: the files are made (staging has just run the publisher), and the open address refuses what Amazon did not sign.
check_roadworks() {
  [ "${roadworks:-}" = true ] || return 0
  local url code made
  url=$(aws cloudformation describe-stacks --stack-name "$name-roadworks" --query "Stacks[0].Outputs[?OutputKey=='ReceiverUrl'].OutputValue" --output text)
  code=$(curl --silent --show-error --max-time 20 --output /dev/null --write-out '%{http_code}' --data '{}' "$url") || fail "the receiver of roadworks does not answer"
  [ "$code" = 403 ] || fail "the receiver of roadworks answered $code to a message that nobody signed, not 403"
  # The address Street Manager has. Only the receiver answers 405 to a look: the site would ask for its password or say 404.
  [ "${address:-}" != true ] || code=$(curl --silent --show-error --max-time 20 --output /dev/null --write-out '%{http_code}' "https://$domain/street-manager") || fail "https://$domain/street-manager does not answer"
  [ "${address:-}" != true ] || [ "$code" = 405 ] || fail "https://$domain/street-manager answered $code, not the 405 of the receiver of roadworks"
  if [ "$env" = production ] && [ -z "$(seen live/roadworks/index.json Size)" ]; then
    made=$(aws cloudformation describe-stacks --stack-name "$name-roadworks" --query 'Stacks[0].CreationTime' --output text)
    [ "$(ago "$made")" -lt 1800 ] || fail "live/roadworks/index.json is not there"
    echo "Roadworks: nothing yet, its stack is new. The first files come within 15 minutes: look then"
    return 0
  fi
  get /live/roadworks/index.json
  made=$(jq -r 'now - (.generatedAt | sub("[.][0-9]+"; "") | fromdateiso8601) | floor' "$answer" 2> /dev/null) || fail "live/roadworks/index.json says no time it was made"
  [ "$made" -le 2700 ] || fail "live/roadworks/index.json was made $made seconds ago"
  echo "Roadworks: made $made seconds ago, last heard from Street Manager: $(jq -r '.heardAt // "never"' "$answer")"
}

limits_in_answer() { jq '[.stretches[]? | select(.limits)] | length' "$answer"; }

# Staging plays back speed limits that are always in force. The issues reader hears of them within half a minute.
check_limits() {
  [ -n "$domain" ] || return 0
  local tries=12 limits
  while true; do
    get /live/issues.json
    limits=$(limits_in_answer) || fail "live/issues.json could not be read"
    [ "$limits" -eq 0 ] || break
    tries=$((tries - 1))
    [ "$tries" -gt 0 ] || fail "no speed limits in live/issues.json. Are the captures under seed-limits/ in the raw bucket? See RUNBOOK"
    sleep 10
  done
  echo "Speed limits: on $limits stretches"
}

# The site: its tiles are in the bucket, the page, the live files and the tiles are closed without the
# password if it has one, and the live files are fresh and the facts file they name can be read.
check_site() {
  [ -n "$domain" ] || return 0
  local tiles expected size path code age facts changed behind issued limits
  tiles=$(jq -r .file data/tiles.json)
  expected=$(jq -r .bytes data/tiles.json)
  size=$(aws s3api list-objects-v2 --bucket "$bucket" --prefix "tiles/$tiles" --query "Contents[?Key=='tiles/$tiles'].Size" --output text)
  [ "$size" = "$expected" ] || fail "tiles/$tiles should have $expected bytes and has: $size. Run scripts/upload-tiles.sh $env"

  if [ "$locked" = true ]; then
    for path in / /live/latest.json "/tiles/$tiles"; do
      code=$(curl --silent --show-error --max-time 20 --output /dev/null --write-out '%{http_code}' "https://$domain$path") ||
        fail "https://$domain$path does not answer"
      [ "$code" = 401 ] || fail "https://$domain$path answered $code without a password, not 401"
    done
  fi

  get /
  get /live/latest.json
  age=$(jq -r 'now - (.checkedAt | sub("[.][0-9]+"; "") | fromdateiso8601) | floor' "$answer") ||
    fail "live/latest.json says no time it was checked"
  [ "$age" -lt 180 ] || fail "live/latest.json was checked $age seconds ago"
  changed=$(jq -r '.changedAt // empty' "$answer")
  facts=$(jq -r '.signsFile // empty' "$answer")
  [ -n "$facts" ] || fail "live/latest.json names no facts file"
  get "/live/$facts"
  jq -e 'type == "array" and length > 0' "$answer" > /dev/null || fail "live/$facts is not a list of signs"
  # The traffic reader runs a few seconds after each latest.json; staging's signs change every minute.
  get /live/traffic.json
  behind=$(jq -r --arg changed "$changed" '($changed | sub("[.][0-9]+"; "") | fromdateiso8601) - (.basedOn | sub("[.][0-9]+"; "") | fromdateiso8601) | floor' "$answer" 2> /dev/null) ||
    fail "live/traffic.json says no time of the signs it was read from"
  [ "$behind" -le 300 ] || fail "live/traffic.json is $behind seconds behind the signs"
  # The issues reader runs every 15 minutes at least, and after every change to closures or floods.
  get /live/issues.json
  issued=$(jq -r 'now - (.generatedAt | sub("[.][0-9]+"; "") | fromdateiso8601) | floor' "$answer" 2> /dev/null) ||
    fail "live/issues.json says no time it was written"
  [ "$issued" -le 1200 ] || fail "live/issues.json was written $issued seconds ago"
  limits=$(limits_in_answer) || fail "live/issues.json could not be read"
  [ "$locked" = true ] && echo -n "Site: closed without the password, " || echo -n "Site: "
  echo "live files $age seconds old, facts file and tiles there, traffic read $behind seconds behind the signs, issues written $issued seconds ago, speed limits on $limits stretches"
}

stacks=$(npx tsx --eval "import { stacksOf, $env } from './infra/config.ts'; console.log(stacksOf($env).join('\\n'))") ||
  fail "could not read the stacks from infra/config.ts"
[ -n "$stacks" ] || fail "infra/config.ts has no stacks for $env"
for stack in $stacks; do
  status=$(aws cloudformation describe-stacks --stack-name "$stack" --query 'Stacks[0].StackStatus' --output text)
  case "$status" in
    CREATE_COMPLETE | UPDATE_COMPLETE) echo "$stack: $status" ;;
    *) fail "$stack is $status" ;;
  esac
done

if [ "$env" = production ]; then
  expected=$(npx tsx --eval "import { production } from './infra/config.ts'; console.log(production.scheduleEnabled ? 'ENABLED' : 'DISABLED')") ||
    fail "could not read infra/config.ts"
  actual=$(aws scheduler get-schedule --name "$name-collect" --query State --output text)
  [ "$actual" = "$expected" ] || fail "the schedule is $actual, infra/config.ts says $expected"
  echo "Schedule: $actual, as configured"
  check_site
  check_history
  check_roadworks
  exit 0
fi

error=$(aws lambda invoke --function-name "$name-collector" --query FunctionError --output text "$answer")
[ "$error" = None ] || fail "the collector threw: $(cat "$answer")"

count=$(jq -r '.signCount // 0' "$answer")
[ "$count" -ge 3000 ] || fail "only $count signs"
echo "Collection: $count signs"

meta=$(aws dynamodb get-item --table-name "$name-state" --key '{"pk":{"S":"META"}}' --query 'Item.pk.S' --output text)
[ "$meta" = META ] || fail "META is missing from $name-state"
echo "State: META is there"

check_site

# Every active source once, then the checker, so that all are fresh when it looks. The names come from
# infra/config.ts, so this list cannot drift from the stack. Try all of them: one run names every broken one.
list=$(npx tsx --eval "import { activeSources, names, staging } from './infra/config.ts'; console.log(activeSources(staging).map(names('staging').source).join('\\n'))") ||
  fail "could not read the sources from infra/config.ts"
mapfile -t functions <<< "$list"
[ -n "$list" ] || fail "infra/config.ts has no sources for staging"
functions+=("$name-source-check")
[ "${history:-}" != true ] || functions+=("$name-history" "$name-nightly")
[ "${roadworks:-}" != true ] || functions+=("$name-roadworks-publish")

broken=()
for function in "${functions[@]}"; do
  # The history jobs may take minutes. With its usual patience of one, the command line would start them again.
  if error=$(aws lambda invoke --function-name "$function" --cli-read-timeout 620 --query FunctionError --output text "$answer"); then
    if [ "$error" = None ]; then
      echo "$function: ok"
      continue
    fi
    echo "SMOKE TEST: $function threw: $(cat "$answer")" >&2
  else
    echo "SMOKE TEST: the call to $function failed" >&2
  fi
  broken+=("$function")
done
[ "${#broken[@]}" = 0 ] || fail "these functions failed: ${broken[*]}"
check_limits
check_history
check_roadworks
