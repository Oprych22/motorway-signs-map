#!/usr/bin/env bash
# Make the map's tile file from the layers that extract.py and land.py left in <out dir>/layers.
#
# Usage: build.sh [--bbox w,s,e,n] <out dir>
#
# All of England: writes <out dir>/roads-<hash>.pmtiles and data/tiles.json.
# With --bbox: writes <out dir>/cut.pmtiles only.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
python=${PYTHON:-$HOME/.cache/signs-osm/venv/bin/python}
image=signs-tippecanoe:2.53.0

usage() { echo "Usage: build.sh [--bbox w,s,e,n] <out dir>" >&2; exit 2; }

bbox=
if [ "${1:-}" = --bbox ]; then
  bbox=${2:-}
  [[ $bbox =~ ^-?[0-9.]+(,-?[0-9.]+){3}$ ]] || usage
  shift 2
fi
[ $# -eq 1 ] && [ -d "$1" ] || usage
out=$(cd "$1" && pwd)
for layer in roads junctions places land; do
  [ -s "$out/layers/$layer.geojsonl" ] || { echo "Missing $out/layers/$layer.geojsonl: run extract.py and land.py first" >&2; exit 1; }
done

docker build --quiet --tag "$image" - < "$here/Dockerfile" > /dev/null

# Nothing is dropped to save space (drop-rate 1, no limits): check_tiles.py judges the sizes instead.
# What keeps tiles small is thinning lines per zoom, to about an eighth of a pixel, and putting
# roads with the same properties in one feature. Zoom 13 is not thinned, and has twice the precision
# because the page enlarges it for every closer zoom. Points where roads meet are never thinned away.
options=(
  --output=/out/building.pmtiles --force --temporary-directory=/out
  --quiet
  --name="Motorway signs: roads"
  --attribution='<a href="https://www.openstreetmap.org/copyright">&copy; OpenStreetMap contributors</a>'
  --minimum-zoom=4 --maximum-zoom=13
  --full-detail=13 --low-detail=12
  --simplify-only-low-zooms --no-simplification-of-shared-nodes
  --no-tiny-polygon-reduction
  --coalesce --reorder
  --drop-rate=1 --no-feature-limit --no-tile-size-limit
  --no-tile-stats
  --named-layer=land:/out/layers/land.geojsonl
  --named-layer=roads:/out/layers/roads.geojsonl
  --named-layer=junctions:/out/layers/junctions.geojsonl
  --named-layer=places:/out/layers/places.geojsonl
)
[ -z "$bbox" ] || options+=("--clip-bounding-box=$bbox")

trap 'rm -f "$out"/building.pmtiles*' EXIT
docker run --rm --network none --memory 4g --user "$(id -u):$(id -g)" --volume "$out:/out" \
  "$image" tippecanoe "${options[@]}"
"$python" "$here/check_tiles.py" "$out/building.pmtiles"

if [ -n "$bbox" ]; then
  file=cut.pmtiles
else
  hash=$(sha256sum "$out/building.pmtiles" | cut -c1-12)
  file=roads-$hash.pmtiles
fi
chmod 644 "$out/building.pmtiles"
mv "$out/building.pmtiles" "$out/$file"
bytes=$(stat -c %s "$out/$file")

if [ -z "$bbox" ]; then
  "$python" - "$out/layers/source.json" "$here/../../data/tiles.json" "$file" "$bytes" <<'PY'
import json, sys
source, target, file, size = sys.argv[1:]
with open(source) as f:
    date = json.load(f)["osmDate"]
with open(target, "w") as f:
    f.write(json.dumps({"file": file, "osmDate": date, "bytes": int(size)}, indent=2) + "\n")
PY
fi
echo "$out/$file: $bytes bytes"
