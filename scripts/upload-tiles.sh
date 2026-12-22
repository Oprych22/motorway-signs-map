#!/usr/bin/env bash
# Puts the road tiles on the site. Usage: scripts/upload-tiles.sh staging|production [folder]
#
# Uploads the file named in data/tiles.json, from where tools/tiles/build.sh leaves it unless told otherwise.
# Its name holds its hash, so it never changes and older ones stay for pages that still use them.
set -euo pipefail
cd "$(dirname "$0")/.."

env=${1:-}
case "$env" in
  staging | production) ;;
  *)
    echo "usage: scripts/upload-tiles.sh staging|production [folder]" >&2
    exit 2
    ;;
esac
folder=${2:-$HOME/.cache/signs-osm/tiles}
export AWS_REGION=eu-north-1

fail() {
  echo "$*" >&2
  exit 1
}

domain=$(npx tsx --eval "import * as config from './infra/config.ts'; console.log(config['$env'].site?.domain ?? '')")
[ -n "$domain" ] || fail "$env has no site in infra/config.ts"

file=$(jq -r .file data/tiles.json)
[ -f "$folder/$file" ] || fail "$folder/$file is not there: build it as tools/tiles/README.md says"
hash=$(sha256sum "$folder/$file" | cut -c1-12)
[ "$file" = "roads-$hash.pmtiles" ] || fail "the content of $folder/$file does not match its name: its hash is $hash"

account=$(aws sts get-caller-identity --query Account --output text)
bucket=$(npx tsx --eval "import { names } from './infra/config.ts'; console.log(names('$env').siteBucket('$account'))")
aws s3 cp "$folder/$file" "s3://$bucket/tiles/$file" \
  --cache-control 'public, max-age=31536000, immutable' --content-type application/octet-stream --no-progress
echo "The tiles are at https://$domain/tiles/$file"
