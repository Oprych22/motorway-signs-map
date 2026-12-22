# Motorway signs: status

Open to everyone at https://signs.bromputers.co.uk since 2026-12-20, with stages 1 to 5: live signs, closures and floods, what the signs
mean, history and problem areas, speed limits, refuge areas and phones, and emergency diversions. Staging runs the same behind a
password, on recordings, plus what is not in production yet: B roads on the map, queues on the A14 and local
roadworks. How to run it: [RUNBOOK.md](../RUNBOOK.md). Designs and plans, stage by stage: `docs/superpowers/`.

## Next, in this order

1. Local roadworks: sign up for Street Manager's open data with `https://signs-staging.bromputers.co.uk/street-manager` (RUNBOOK "Roadworks", step 3),
   then look for `confirmed` in the log of `roadworks-receive`. The address works once the commit that adds it is on staging.
2. A day on staging, then production by hand: B roads, the A14 and local roadworks together. After it, remake production's history from
   2026-12-18 11:00 UTC and run the nightly job once (RUNBOOK, "The history"). Until then its replay and Problem areas have no A14.
3. From 1 January 2027: `npm run roadworks -- fill` with December's archive.
4. Cost: about 25 USD a month at the rate of 21 December, over the target of about 10 GBP. About half of that was list calls to S3, probably from
   looking up flood areas on each run; since 22 December they stay in memory between runs. Expected now: about 12 USD, before local roadworks.
   Check the first whole day after it reached staging, and again after production (Cost Explorer, tag `project`, by operation).
5. The first live diversion that shows: is it the right road, direction and length? If it is wrong: RUNBOOK "Diversions", `WRONG`. The M20 closure
   of 22 December showed none, rightly: there is no route in the data for those junctions.
6. A look on a phone, then stop the home preview (`tools/home-preview/`) and take it off the site board. A slow tablet if possible: `/?measure`.
7. After 2027-03-28, whether the time window of unplanned closures is UK time or UTC: if the newest hour is missing, it is UK time.
8. The traffic forecast, the next stage. It needs some weeks of history, so it starts with its own design in January.

The first busy weekday, 21 December, was clean: no failed run of the signs, closures or speed limits, and no `429` in the logs. Floods failed 4 times
(503 from the Environment Agency), each time good again at the next run.

## Waiting on others

- National Highways said on 2026-12-18 that storing the signs is "fine for now". Their exact words still belong in `docs/`. If they change
  their mind: RUNBOOK "Switch production collection on or off".
- Weather in production: ask Open-Meteo whether a free site with a business credit counts as non-commercial. Their terms do not say.

## Known gaps

- The A282 (Dartford Crossing) is not in the road network, so its closures do not show. What else is missing: `data/network-gaps.md`.
- 258 km of motorway, both directions counted, is in no stretch, so signs and closures there cannot be placed.
- The check for missing turns does not see the M4 eastbound from Wales to the M49, motorways without any stretch, or turns behind more than
  3 km of road in no stretch.
- `isTurnRound` in `src/network/next.ts` knows only exact opposite words, so a road whose direction word changes part-way could get a U-turn.
  There is no such case today.
- Of the A roads only the A14 has queues. Most others have no junction numbers, so they need a design of their own.
- The A14 has no emergency diversions, refuge areas or phones.
- Journeys will need another rule for three turns that join a stretch far from its start, and for interchanges through an ordinary roundabout.
- A well-formed closures answer that is much shorter than usual is believed, so closures can vanish for an hour. The raw copy shows it.
- Emergency closures before 2026-12-19 are missing from the history: until then they were asked for without a time window, which nearly
  always gives an empty list.
- `npm run dev:web` does not start the map: murmurhash-js has no default export for Vite's dev server. The built page is fine.
- The AWS account has no spend limit, only budgets and alarms.

## What the sources turned out to do

- **Signs:** the whole network comes in five pages. The feed repeats records: about 3,890 real signs, not 4,256. `modifiedSinceDateTime` does not
  filter, so the collector takes full snapshots and compares them itself.
- **Pace:** new messages are published in batches every few minutes. One batch in the evening peak of 2026-12-14 changed 397 signs,
  switched 106 on and 64 off.
- **Closures:** one closure can be several separate pieces of road, while `line` is one flat list of points. Split them before drawing.
- **Emergency closures:** every one says it ends 15 minutes after its start, even while it goes on for hours, and has no title.
- **Forgotten signs:** two A14 signs still said "closed" three months later. Trouble left on a sign for more than 12 hours is not drawn.
- **Local roadworks:** Street Manager only sends, it cannot be asked: 1,028,446 messages in November 2026, up to 178 in one second.
- **Journey times:** some signs are no longer changed by anybody, so a time older than 6 hours is ignored.
- **Roads:** `data/network.json.gz` holds 1,151 stretches from junction to junction, 118 of them on the A14, and covers 682 of the 692 that signs name. How to rebuild
  it: `tools/roads/README.md`.

## Why signs

Roadworks, closures, chargers and fuel prices already had good live maps in December 2026. No public web map of what the signs say
turned up, though a web search cannot prove there is none. The signs also tell more than they seem to: queue warnings place
the jams, and journey times give speeds.
