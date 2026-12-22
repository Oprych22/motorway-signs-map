#!/usr/bin/env bash
# The browser tests in the same image as CI, for a machine without the system libraries that WebKit needs.
# Usage: npm run e2e:container [-- playwright arguments]. SITE_URL and SITE_PASSWORD are passed on.
set -euo pipefail
cd "$(dirname "$0")/.."

image=$(sed -n 's/^ *image: \(mcr[.]microsoft[.]com\/playwright:.*\)$/\1/p' .github/workflows/ci.yml | head -n 1)
[ -n "$image" ] || {
  echo "No Playwright image in .github/workflows/ci.yml" >&2
  exit 1
}

# Only the names of the variables: command lines can be seen by others.
exec docker run --rm --init --ipc=host --cpus="${CPUS:-4}" \
  --user "$(id -u):$(id -g)" --env HOME=/tmp --env CI --env SITE_URL --env SITE_PASSWORD \
  --volume "$PWD:$PWD" --workdir "$PWD" "$image" npx playwright test "$@"
