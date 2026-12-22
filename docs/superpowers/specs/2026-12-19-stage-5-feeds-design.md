# Stage 5: speed limits, diversions, road features

Michael, 2026-12-19: "Yes build all the new data feeds and deploy". Built by subagents on his request, one worktree each, merged one at a time.
He chose one thing himself: diversions appear when the signs say a stretch is closed. Everything else here is Claude's call, for him to correct
when he sees it. Facts and measurements: 2026-12-19-stage-5-research.md; read that first.

**Why:** all five National Highways services on the map, so that it shows what is happening on a motorway and what that means for someone there.
**Not:** a route planner, or advice on where or how fast to drive. The signs on the road always win, and the page says so.

## A. Speed limits

- Two sources, `speed-limits-unplanned` (even minutes except :30 and :44, written out in the cron) and `speed-limits-planned` (hourly, :44). Same host,
  key, paging and no retries as closures, at most 3 pages. Unplanned asks for the last 24 hours (one page, 483 records, 2026-12-19).
  The key allows 10 calls a minute: the signs never wait, and closures and limits share 3 in any 60 seconds (counted in the `sources` table). With the
  signs at 5 pages, answers of even speed and no retries that is at most 10 in any 60 seconds; with retries it can be more, and National Highways answers
  429, which the signs ask again while they have a retry left. A test plays the schedules. Not fixed seconds in the minute: EventBridge starts a schedule
  at a second of its own choice (the signs' is :12), so that would mean waiting, and paying, most of a minute.
- A record is in force when its status is `active`. For unplanned ones the end is always start + 15 minutes: ignore it. 0, `suspended` and
  `isSignalWorking` false mean no limit known. km/h to mph, rounded; only 20 to 70 in tens, else dropped and counted.
- Placed as closures are: unplanned by its place in sign words (`placeOnSigns`), planned by its place text, then road, direction and line. Never guessed.
  Then its own line says which part of the stretch (`parts`, km from the start). Under 200 m is left out unless the record is no longer than that,
  and so are roadworks on a slip road only. Signals with the same limit at most 500 m apart are one part. Never more than a record says.
- Per stretch the lowest mandatory limit, and an advisory one beside it when lower: two facts, neither hides the other. None where a mainline
  closure is in force.
- The page: a line on the stretch card, "40 mph limit, on the signs since 20:13" or "50 mph limit, roadworks", "advisory" said when it is, "on part of this stretch"
  under 90%. From close in, a small plain number along that part, for mandatory limits only: no red ring and no shape of a road sign. The card adds "Follow the signs on the road." A late source shows nothing: issues.json says
  when each was read, the page hides limits after 15 minutes (signs) or 150 (roadworks) by its own clock, and the reader runs every 5 minutes.
  Never "no limit".
- Not in the replay or in problem areas in this stage; the raw answers are kept, so it can be added.

## B. Diversions

- When (made stricter after the review of 2026-12-19; `src/diversions/decide.ts`, `plannedShut` in `src/issues/read.ts`): every stretch of the closed
  run is named as closed by at least two signs, the newest set within 12 hours, or has an unplanned mainline closure in force. A sign that only stands
  there does not count, nor does one sign alone. A run closed by such a sign beside it makes the run longer, so then there is no route.
- NOT when a planned closure may explain it, on the run or on the stretch before or after it (slip roads at its ends count). One may from 90 minutes before its
  start, in its window whatever its status, for as long as National Highways calls it active, and for 3 hours after its end.
  The feed drops a closure as soon as it ends, also when the works finish early, while signs may still be lit. So the store remembers one that was active, in its window or
  just ended for 3 hours (`goneAt`), for this rule only: it is not drawn, counted or on a card.
- One that cannot be placed blocks, on each motorway that it is on by its title or places, the stretches within 1 km of its points, both ways, with the one
  before and after each; all of the motorway only when none is that near. One that names no road blocks every route.
  Lane and hard shoulder closures do not count. Closures missing, late, or without `plannedShut`: no route at all.
- "CLOSED / M6 J9-J10" is read as that run, not as the place of the sign: closed messages only, for all of the map. On a later line only when no
  other line names a road and the line has no other trouble: "A417 CLOSED / M5 J12-J11 DELAYS" does not close the M5, nor the other way round.
- What: National Highways' emergency route for exactly that stretch, from their open data, matched as in the research (road, direction, junctions, and
  60% of the line within 30 m), complete routes only. One file per stretch on the site, made by a script and checked into `data/`, loaded when
  the card opens. A closure over several stretches shows a route only if one route covers exactly that run; single ones are never chained.
- The card: "National Highways' emergency diversion for this stretch", the symbol to follow (drawn, and in words), the strictest height, width and weight
  limit of both layers, its length and its two junctions, when the route was last changed, and "It may not be in use. Follow the signs on the road." A button shows the route on the map as a
  dashed line. Without a route: what the signs say and "Follow the signs on the road", nothing invented. Never "suitable for lorries".
- Classes 2a and 2b: "Not for heavy goods vehicles". A symbol on a sign is not translated yet; codes seen with "Diversion / follow" are logged.
- Credit on the card and on the About page: the Ordnance Survey words of the research. Not in the footer (four lines on a phone).
- The data is refreshed by hand, as the road tiles are; RUNBOOK says how. Older than 12 months: a test fails.

## C. Road features

- Refuge areas and emergency telephones, from `roadLimitsAndFeatures`, one static file made by a script, as above. Only those on our roads
  (within 50 m, same direction when given), positions to 5 decimals, at most 200 KB gzipped in all.
- The page: loaded from zoom 11, drawn from zoom 12 as small quiet symbols, below bands and signs. A tap says what it is and where. A switch
  "Refuge areas and phones" in the panel, on by default.
- No bus stops, though the same service has them (dropped 2026-12-19, after a look at the data). Of 2,133 records 185 are no stops but
  points of a timetable, and only 155 of the rest are within 50 m of our motorways, nearly all on bridges and in side streets. On a map of motorways
  they would mislead.
- Left out: a phone whose marker letter and place are those of the other carriageway, whatever its words say. A phone within 20 m of a refuge area on the
  same carriageway is shown as part of it.
- Never claims that a phone works; a record that says it is out of service is left out.

## Shared rules

- Colours, type and tone from DESIGN.md. Traffic stays what is seen first: "it's the main purpose of the site" (Michael).
- Everything keyboard-usable, with words for screen readers, and fine at 320 pixels wide. No new cookies, hosts or dependencies in the page.
- Test first, as the repo does. `npm run check` green before handing back.
- Staging plays recorded answers back (no key there): `test/fixtures/` gets them, the seeds are uploaded by the lead.

## Approaches considered

- A source per feed in the existing registry (chosen): the store, alarms, late checks and replay come with it. A separate service: more to run, no gain.
- Diversions live from ArcGIS at each closure: always fresh, but the page would hang on another host at the worst moment. Files: chosen.
- Features in the road tiles: those are rebuilt twice a year and carry another licence. Own file: chosen.
