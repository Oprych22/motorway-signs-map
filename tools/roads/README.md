# tools/roads

Turns an England OpenStreetMap file into the motorway ways (and the A14), links and numbered junctions the
sign-matching code needs. Python, run by hand; it is not part of `npm run check` or CI.

Data (c) OpenStreetMap contributors, ODbL. Anything that shows or ships this data must credit
OpenStreetMap contributors and say it is under the Open Database Licence.

## Set up

    python3 -m venv ~/.cache/signs-osm/venv
    ~/.cache/signs-osm/venv/bin/pip install -r tools/roads/requirements.txt

The England extract (`england.osm.pbf`, about 1.7 GB) is downloaded by hand; this tool never fetches
map data and never calls Overpass.

## Run

    ~/.cache/signs-osm/venv/bin/python tools/roads/extract.py ~/.cache/signs-osm/england.osm.pbf ~/.cache/signs-osm/network-extract.json

A full read takes about 45 seconds and 3 GB of memory. It prints the counts: `highway=motorway` ways, trunk `(M)`
ways, link ways, nodes, numbered junctions and skipped ways. The output file is not committed.

## Output

    { "osmDate": string,
      "ways": [{ "id", "kind": "motorway"|"link", "refs": string[], "oneway": boolean, "nodes": number[] }],
      "nodes": { "<id>": [lat, lon] },
      "junctions": { "<node id>": "<ref>" } }

- Kept ways: `highway=motorway`, `highway=motorway_link`, and `highway=trunk` whose ref contains `(M)`
  (kind `motorway`). `refs` is the ref split on `;`.
- Also the A roads in `NUMBERED_A_ROADS`, today the A14, with kind `motorway`, and each `trunk_link` and unnumbered trunk roundabout that joins them, directly or through
  another one. These are one-way only when tagged so. Another road that shares the way is left out of `refs`.
- For a motorway `oneway` is true unless the way is tagged `oneway=no`. With `oneway=-1` the nodes are reversed, so
  travel always goes in node order.
- `nodes` holds every node used by a kept way. `junctions` holds only `highway=motorway_junction` nodes
  with a `ref` that lie on a kept way; the ref is trimmed, otherwise as tagged.
- `osmDate` is the file header's replication timestamp. If the header has none it is the empty string.
- A way with a node missing from the file is skipped. The run prints how many and which; for the file of
  2026-12-13 that is none.

## Build the network

From the extract, `scripts/build-network.ts` makes the stretches from junction to junction. It takes about
7 seconds, from the top of the repo:

    npx tsx scripts/build-network.ts --extract ~/.cache/signs-osm/network-extract.json

It reads junction pairs and direction words from the capture in `test/fixtures/`; `--signs <pages.json.gz>`
takes another one. It writes `data/network.json.gz` (the network, see `src/network/types.ts`) and
`data/network-gaps.md` (what signs name that the network lacks, lengths that look odd, turns between motorways
that have no link, and motorway in no stretch). The same input always gives the same bytes. Commit both files
together, after reading the changes in the gaps: a test checks that they belong together. Another test
fails when fewer than 600 of the stretches that signs name are covered.

`data/network.json.gz` is derived from OpenStreetMap, so it is under the Open Database Licence (ODbL) 1.0:
credit "(c) OpenStreetMap contributors" wherever it is shown, and offer a changed version that is made
public under the same licence. https://www.openstreetmap.org/copyright

## Test fixture

`test/fixtures/osm-m6-m5.json.gz` is the same shape, gzipped: every way with ref exactly M5, M6 or M50
(not "M6 Toll" or "M60") plus every link joined to them, directly or through other links, with only
their nodes and junctions. Rebuild it from a full extract (gzip mtime 0, so the bytes are repeatable):

    python3 tools/roads/extract.py --fixture ~/.cache/signs-osm/network-extract.json test/fixtures/osm-m6-m5.json.gz

## Python tests

    cd tools/roads && ~/.cache/signs-osm/venv/bin/python -m unittest

With a plain `python3` it works too, but leaves out the test that needs osmium.
