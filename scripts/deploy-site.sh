#!/usr/bin/env bash
# Builds the page and puts it on the site. Usage: scripts/deploy-site.sh staging|production
#
# New files first and index.html last, so a visitor never gets a page whose files are not there yet;
# the tile file it names is checked before anything is uploaded, and the emergency routes go up before it.
# Nothing is deleted: a page opened before the upload still finds its old files.
set -euo pipefail
cd "$(dirname "$0")/.."

env=${1:-}
case "$env" in
  staging | production) ;;
  *)
    echo "usage: scripts/deploy-site.sh staging|production" >&2
    exit 2
    ;;
esac
export AWS_REGION=eu-north-1

about=$(npx tsx --eval "import * as config from './infra/config.ts'; const c = config['$env']; console.log(c.site ? [c.site.domain, config.hasHistory(c), config.hasRoadworks(c)].join(' ') : '')")
read -r domain history roadworks <<< "$about"
[ -n "$domain" ] || {
  echo "$env has no site in infra/config.ts" >&2
  exit 1
}

# The words of the site say nothing of what this environment does not have.
ROADWORKS=$roadworks npm run build:web

# The browser refuses a script or style of the wrong type, so none is left to guessing.
content_type() {
  case "$1" in
    *.html) echo 'text/html; charset=utf-8' ;;
    *.js) echo 'text/javascript; charset=utf-8' ;;
    *.css) echo 'text/css; charset=utf-8' ;;
    *.md | *.txt) echo 'text/plain; charset=utf-8' ;;
    *.xml) echo 'application/xml; charset=utf-8' ;;
    *.json) echo 'application/json' ;;
    *.jsonld) echo 'application/ld+json' ;;
    *.png) echo 'image/png' ;;
    *.svg) echo 'image/svg+xml' ;;
    *.woff2) echo 'font/woff2' ;;
    *.woff) echo 'font/woff' ;;
    *.pbf) echo 'application/protobuf' ;; # a type that CloudFront compresses
    *)
      echo "No content type for $1: add it to scripts/deploy-site.sh" >&2
      return 1
      ;;
  esac
}

mapfile -t assets < <(cd web/dist && find assets -type f | sort)
mapfile -t others < <(cd web/dist && find . -type f -not -path './assets/*' -not -path ./index.html -printf '%P\n' | sort)
# Without a history there is nothing to put on this page.
if [ "$history" != true ]; then
  kept=()
  for file in "${others[@]}"; do [ "$file" = problem-areas.html ] || kept+=("$file"); done
  others=("${kept[@]}")
fi
for file in "${assets[@]}" "${others[@]}"; do
  content_type "$file" > /dev/null
done

account=$(aws sts get-caller-identity --query Account --output text)
bucket=$(npx tsx --eval "import { names } from './infra/config.ts'; console.log(names('$env').siteBucket('$account'))")

# The page names its tile file, so that file has to be there before the page is.
tiles=$(jq -r .file data/tiles.json)
expected=$(jq -r .bytes data/tiles.json)
size=$(aws s3api list-objects-v2 --bucket "$bucket" --prefix "tiles/$tiles" --query "Contents[?Key=='tiles/$tiles'].Size" --output text)
[ "$size" = "$expected" ] || {
  echo "tiles/$tiles should have $expected bytes and has: $size. Run scripts/upload-tiles.sh $env first" >&2
  exit 1
}

upload() { # upload <file> <max-age and so on>
  local type
  type=$(content_type "$1")
  aws s3 cp "web/dist/$1" "s3://$bucket/$1" --cache-control "public, max-age=$2" --content-type "$type" --no-progress
}

# The emergency routes, one small file each, under a name that changes with any of them: so only after a refresh, and the
# routes of before stay for pages still open. The page finds them through a file of its own, uploaded after.
routes=$(jq -r .version data/diversions.json)
expected=$(jq -r '.routes | length' data/diversions.json)
there=$(aws s3api list-objects-v2 --bucket "$bucket" --prefix "diversions/$routes/" --query 'length(Contents || `[]`)' --output json)
if [ "$there" = "$expected" ]; then
  echo "diversions/$routes/ is there: $there files"
else
  jq -r '.routes[]' data/diversions.json | xargs -P 8 -I '{}' aws s3 cp "data/diversions/{}" "s3://$bucket/diversions/$routes/{}" \
    --cache-control 'public, max-age=31536000, immutable' --content-type application/json --only-show-errors
  echo "diversions/$routes/: $expected files uploaded"
fi

for file in "${assets[@]}"; do
  upload "$file" '31536000, immutable'
done
for file in "${others[@]}"; do
  case "$file" in
    fonts/*) upload "$file" 86400 ;;
    *) upload "$file" 60 ;;
  esac
done
upload index.html 60
echo "The page is at https://$domain"
