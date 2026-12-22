# tools/tiles

Makes the map: one PMTiles file with the roads, junctions, towns and land, and the heading of the
traffic at every sign. Run by hand, about twice a year; it is not part of `npm run check` or CI.

## What it makes

| File | What | In git |
|---|---|---|
| `~/.cache/signs-osm/tiles/roads-<hash>.pmtiles` | the map, zoom 4 to 13, about 31 MB | no |
| `data/tiles.json` | its name, the date of the OpenStreetMap data, its size | yes |
| `data/bearings.json` | sign id to degrees of travel, 0 is north | yes |
| `data/junctions.json` | every junction number once, for the page | yes |
| `test/fixtures/roads-birmingham.pmtiles` | a cut of the same map for tests, about 520 KB | yes |
| `web/public/fonts/` | the map font, characters 0 to 511, and its licence | yes |

Layers: `land` (`england`), `roads` (`k`: motorway, trunk, primary or secondary, a B road; `link`: slip road; `ref`, absent when
the road has no number), `junctions` (`ref`, `road`), `places` (`name`, `k`: city or town).

- First zoom: motorways 4, trunk roads 6, primary roads 8, slip roads 10, B roads 11; cities 5, towns 9, junctions 9.
- Trunk roads with `(M)` in their number count as motorways, as in `tools/roads`. The Dartford Crossing is the
  A282, a trunk road, so it starts at zoom 6.
- B roads are background: they are left out of the headings and of the search for a junction's road.
- A junction usually has one point for each direction, at the start of its slip road. `junctions.py` makes one of
  them, in the middle, for the page.
- Roads stop a little way into Wales and Scotland, where the England extract stops.

## Set up

Docker, and Python packages:

    python3 -m venv ~/.cache/signs-osm/venv
    ~/.cache/signs-osm/venv/bin/pip install -r tools/tiles/requirements.txt

Downloads, by hand:

- `~/.cache/signs-osm/england.osm.pbf` (1.7 GB), the England extract, as for `tools/roads`
- `~/.cache/signs-osm/land/land-polygons-complete-4326.zip` (930 MB), from
  https://osmdata.openstreetmap.de/download/land-polygons-complete-4326.zip

## Run

From the top of the repo:

    PY=~/.cache/signs-osm/venv/bin/python
    OUT=~/.cache/signs-osm/tiles
    mkdir -p $OUT/layers
    $PY tools/tiles/extract.py ~/.cache/signs-osm/england.osm.pbf $OUT/layers
    $PY tools/tiles/land.py ~/.cache/signs-osm/land/land-polygons-complete-4326.zip ~/.cache/signs-osm/england.osm.pbf $OUT/layers
    $PY tools/tiles/bearings.py $OUT/layers/carriageways.jsonl test/fixtures/signs-2026-12-15.json.gz data/bearings.json
    $PY tools/tiles/junctions.py $OUT/layers/junctions.geojsonl data/junctions.json
    tools/tiles/build.sh $OUT
    tools/tiles/build.sh --bbox -2.15,52.35,-1.55,52.65 $OUT
    cp $OUT/cut.pmtiles test/fixtures/roads-birmingham.pmtiles
    npx vitest run test/tiles.test.ts

On the home server, with other work running: `extract.py` 51 s (2.5 GB of memory), `land.py` 34 s (3.5 GB),
`bearings.py` 3 s, `build.sh` 40 to 60 s. The same input gives the same file, so the same name.

`build.sh` runs tippecanoe 2.53.0 in a container with no network. It prints the largest tile of every zoom and
fails when one is over 100 KB.

## What is thinned, and what is not

Nothing is thinned in the layers. `extract.py` joins the short ways OpenStreetMap cuts a road into, without
moving or dropping a point. tippecanoe then thins lines for zooms 4 to 12 only, by about an eighth of a pixel
on screen, and never at a point where roads meet. Zoom 13 keeps every point, at twice the precision, because
the page enlarges it for all closer zooms. No road is dropped to save space.

## Bearings

The heading of the nearest one-way piece of road with the sign's road number, within 200 m and within 100
degrees of the sign's direction when that is a compass word. "Clockwise" and "anticlockwise" signs take the
nearest. National Highways' `A1M` is OpenStreetMap's `A1(M)`, and its `M600` is the `M6 Toll`. Signs with no
match are left out and printed, most of them on link roads between two motorways: 29 of 3,890 in the capture.

## Land

The coast is OpenStreetMap's coastline; England is boundary relation 58447. The England extract lacks one 55 m
way of that boundary, on the Welsh border near Ellesmere. `land.py` closes a single gap of up to 100 m with a
straight line, says so, and refuses anything worse.

## The font

Overpass SemiBold, from https://github.com/RedHatOfficial/Overpass/releases/tag/v3.0.5 (`overpass-3.0.5.zip`,
sha256 `87d738d647546f95996f8a2ad9e2d4b19f93718e7a1695a3831d2d900d132562`). The glyph files come from fontnik,
installed outside this repo:

    npm install fontnik@0.7.7
    node_modules/fontnik/bin/build-glyphs <folder>/webfonts/overpass-webfont/overpass-semibold.ttf <empty folder>

Keep `0-255.pbf` and `256-511.pbf`. Their place is `web/public/fonts/Overpass SemiBold/`.

## Licences

- Roads, places, coast and border: (c) OpenStreetMap contributors, ODbL 1.0. The tile files and
  `data/bearings.json` are made from them, so credit "(c) OpenStreetMap contributors" with a link to
  https://www.openstreetmap.org/copyright wherever they are shown.
- Overpass: (c) 2015 Red Hat, Inc., SIL Open Font License 1.1 (`web/public/fonts/LICENSE.md`).
- tippecanoe: BSD 2-Clause. Only used here, not shipped.

## Python tests

    cd tools/tiles && ~/.cache/signs-osm/venv/bin/python -m unittest
