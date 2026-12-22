#!/usr/bin/env bash
# Sets or changes the password of a site. Usage: scripts/set-site-password.sh staging
#
# Asks for the password twice without showing it, then puts it in both places that need it, so they cannot drift:
# - the site's key value store, under `auth`, as the whole header a browser sends ("Basic " + base64 of user:password),
#   which is what infra/password.js compares;
# - the GitHub secret <ENV>_SITE_PASSWORD, as the password alone, for the smoke test and the browser tests.
# Both go to their command on stdin, never on a command line. Needs the site stack deployed, `aws login` and `gh auth`.
set -euo pipefail
cd "$(dirname "$0")/.."

env=${1:-}
case "$env" in
  staging | production) ;;
  *)
    echo "usage: scripts/set-site-password.sh staging|production" >&2
    exit 2
    ;;
esac
export AWS_REGION=eu-north-1
MIN_LENGTH=20

site=$(npx tsx --eval "import * as config from './infra/config.ts'; const site = config['$env'].site; console.log(site?.password ? [config.names('$env').siteStack, config.SITE_USER].join(' ') : '')")
[ -n "$site" ] || {
  echo "$env has no site with a password in infra/config.ts" >&2
  exit 1
}
read -r stack user <<< "$site"

arn=$(aws cloudformation describe-stacks --stack-name "$stack" \
  --query "Stacks[0].Outputs[?OutputKey=='KeyValueStoreArn'].OutputValue" --output text)
[[ "$arn" == arn:* ]] || {
  echo "$stack has no KeyValueStoreArn output: deploy the site stack first" >&2
  exit 1
}

# A long one: Basic Auth has no limit on tries, and this script can type it in for you.
echo "A password of at least $MIN_LENGTH characters for user '$user' (for example from: openssl rand -base64 24)." >&2
IFS= read -rs -p 'Password: ' password && echo >&2
IFS= read -rs -p 'Again: ' again && echo >&2
[ "$password" = "$again" ] || {
  echo 'The two were not the same. Nothing was changed.' >&2
  exit 1
}
unset again
[ "${#password}" -ge "$MIN_LENGTH" ] || {
  echo "Shorter than $MIN_LENGTH characters. Nothing was changed." >&2
  exit 1
}
[[ "$password" != *:* ]] || {
  echo 'A colon cannot be in a Basic Auth password. Nothing was changed.' >&2
  exit 1
}

# The store refuses a change unless it names the store's current version.
etag=$(aws cloudfront-keyvaluestore describe-key-value-store --kvs-arn "$arn" --query ETag --output text)
header="Basic $(printf '%s:%s' "$user" "$password" | base64 --wrap=0)"
# The AWS command line reads its input file twice, so a pipe arrives empty: a file that only this user can read,
# in a folder of its own, removed however the script ends.
private=$(mktemp -d)
trap 'rm -rf "$private"' EXIT
(umask 077 && jq --null-input --compact-output --arg arn "$arn" --arg etag "$etag" --arg value "$header" \
  '{KvsARN: $arn, Key: "auth", Value: $value, IfMatch: $etag}' > "$private/put.json")
unset header
aws cloudfront-keyvaluestore put-key --cli-input-json "file://$private/put.json" --output text --query ETag > /dev/null
rm -rf "$private"
echo "The site's store has the new password." >&2

secret="$(tr '[:lower:]' '[:upper:]' <<< "$env")_SITE_PASSWORD"
printf '%s' "$password" | gh secret set "$secret"
unset password
echo "GitHub has it as $secret. Check: no password gives 401, and the browser asks for it." >&2
