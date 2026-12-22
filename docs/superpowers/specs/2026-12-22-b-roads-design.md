# B roads on the map

Approved by Michael 2026-12-22, after a trial with measurements. Small change: this note is also the plan.

**Why.** The map stops at A roads, so close in there are large empty areas. B roads fill them in. They are background only: no
sign stands on one, so they never carry boards, bands or closures.

**Goals.** B roads from zoom 11, quieter than every other road. No slower that a visitor would notice.
**Not in it.** Minor roads (`tertiary` and below), live data on B roads, queues on A roads (the next feature, its own design).

## Approaches
1. B roads only, from zoom 11. CHOSEN. In the trial they started at zoom 10 and crowded the view of Birmingham.
2. B and minor roads. As fast to use, but a 39 MB file and a busier map. Can be added later in the same way.
3. A second tile file, loaded close in. More requests and another file to deploy, for nothing: the pieces are small.

## What the trial measured
Middle of three runs each, processor slowed 4 times, no graphics chip, B roads from zoom 10. Compare the columns, not with a real phone.

| | A roads only | + B | + B and minor |
|---|---|---|---|
| Tile file | 27.2 MB | 31.7 MB | 39.0 MB |
| Usual `?measure` route, slowest detail | 1,912 ms | 1,798 ms | 1,864 ms |
| London and Manchester, slowest detail, desktop | 631 ms | 697 ms | 864 ms |
| Same, phone size on 10 Mbit/s with 60 ms delay | 432 ms | 470 ms | 486 ms |
| Same, 95% of frames, desktop | 117 ms | 133 ms | 150 ms |

## How
- `tools/tiles/extract.py`: OpenStreetMap's `secondary` roads and their slip roads, from zoom 11. They are left out of
  `carriageways.jsonl` and of the search for a junction's road, so `data/bearings.json` and `data/junctions.json` must come out unchanged.
- `web/src/map/style.ts`: a colour of their own, thinner than primary, under all other roads; number plates from zoom 13.
- Checks: Python tests, `npm run check`, the browser tests, the 100 KB limit a tile, then Michael's phone on the home preview.
- Going live needs `scripts/upload-tiles.sh` for staging and production before the push (it needs `aws login`).
