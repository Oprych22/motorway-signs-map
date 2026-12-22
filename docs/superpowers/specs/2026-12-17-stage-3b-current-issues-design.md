# Stage 3b: current issues from the other sources (design)

Status: APPROVED by Michael 2026-12-17, with the evening closures capture (section 8a). Adds to `2026-12-14-motorway-signs-design.md` (goal G8, sections 3, 5.1, 5.7,
9) and builds on `2026-12-17-stage-3a-reading-the-signs-design.md`. Where they differ on stage 3b, this one wins.
"My call" marks a choice Claude made; Michael can overrule any of them.

## 1. Intent and why

Stage 3a shows what the signs say is wrong. Stage 3b adds what the other sources know about the same roads: closures
from National Highways, bad weather from Open-Meteo, and floods from the Environment Agency.

Michael's why (2026-12-17): it is all additive, more information towards routing, "eventually building to some route
planner". So what matters most is not a pin on the map but **which stretches an issue touches, and from when to when**.
Journeys (stage 6) are chains of stretches, and predictions (stage 5) are per stretch, so an issue placed on stretch ids
with a time window is what they will use. Drawing it on the map and in the stretch card is how a visitor sees it now.

Where it runs: staging only, as 3a. Production's site and signs stay off until National Highways has answered and
Michael says so; production collects only floods and bank holidays today (Michael's word is needed for any other source
there).

## 2. Goals, non-goals, anti-goals

Goals:
- G1 Every closure, weather reading and flood that touches the motorway network is placed on stretch ids
  (`M6/southbound/J6-J5`), with its time window and its source.
- G2 Now on the map, coming up in the card (Michael, 2026-12-17, option B): what is in force now is drawn; what starts in
  the next 12 hours shows only in the stretch card. 12 hours is my call, so that late at night the card still shows the
  early-morning closures.
- G3 The look Michael picked (2026-12-17, option A, "a closed road is a closed road"): a carriageway closure in force gets
  the same red hatching as "CLOSED" read off a sign. Bad weather and floods get a small ink symbol on the stretch; floods
  also get a pale water area.
- G4 One list: above "Biggest hold-ups now", a short "Now on the motorways" summary, one line per kind, each naming its
  source; a line fits the map to those stretches.
- G5 Honest: every issue names its source and when it was last read; a late source greys out and says so.
- G6 The signs and the other sources cannot break each other: separate reader, own queue, own alarms (as 3a).

Non-goals: TfL disruptions (London, mostly local roads; still collected) and Met Office warnings (the feed has been empty
every time it was looked at; still collected) are not shown. Bank holidays wait for stage 5. No time slider (that is the
start of journeys, stage 6). No history of issues (stage 4). Slip roads are not places (as 3a). A-road stretches (not in
the network).

Anti-goals: a general roadworks map (liveroad.app owns that; 534 of 827 closure records are narrow lanes and speed
limits, and they draw nothing); a closure drawn on both carriageways when only one is shut (from zoom 9.5, as the bands);
weather drawn where it is fine; a new colour competing with the amber and the red; an issue shown as current when its
source is late.

## 3. Constraints and facts

- Everything from stages 2 and 3a: eu-north-1, about GBP 10 a month for the whole project, CDK, staging only.
- **Closures** (capture `test/fixtures/closures-2026-12-15.json.gz`, 827 records, taken 14:55 UTC): status 675 planned,
  98 active, 54 suspended. `roadOrCarriagewayOrLaneManagementType`: 292 `carriagewayClosures`, 534 `other` (narrow lanes,
  speed restrictions), 1 `laneClosures`. Of the 292, 183 are slip-road closures by their wording. A carriageway closure
  usually runs about 9 hours (median; 90% within 10), overnight, but some span weeks ("M6 Southbound Jct 6 to Jct 5
  carriageway closure", active 2026-12-08 to 2027-01-09). Only `overallStartTime` and `overallEndTime` are given; no
  daily periods. The parser does not keep the management type today; it must.
- Closures are a line of points per section, in no useful order, sections can be far apart (README "Good to know"). The
  description names road, direction and junctions ("M25 Clockwise Jct 22 Exit Slip Road closure").
- Planned closures are fetched at 30 past each hour, unplanned every 2 minutes (`src/events/registry.ts`).
- **Weather**: Open-Meteo, one request for about 100 points along the network (`src/sources/weather-points.json`),
  hourly for the next 48 hours: temperature, precipitation, snowfall, visibility, gusts. Kept raw only; nothing parses
  it. Every 30 minutes in production's schedule, every 3 hours on staging. So weather has "coming up" too.
- **Floods**: EA `/flood-monitoring/id/floods`, each with `floodAreaID`, a severity ("Flood alert", "Flood warning",
  "Severe flood warning", "Warning no longer in force") and a link to the area's outline
  (`/flood-monitoring/id/floodAreas/<id>/polygon`, GeoJSON; not yet fetched by us). The parser keeps no position today.
- Events are stored per source in the `sources` table (`src/store/events.ts`), with a freshness record per source.
- **Staging replays closures** (`infra/sources-stack.ts`, `seed-closures/planned/` and `unplanned/` through
  `src/sources/replay.ts`); production's closures are off (`activeSources`, `infra/config.ts`). So until the switch to
  live closures, the only closures 3b reads are the 2026-12-15 14:55 UTC records, with fixed statuses and times.
- The network (`data/network.json.gz`): 1,031 stretches with id, line and length; motorways and A(M) only.

## 4. Approaches (Michael picked B, 2026-12-17)

- A. Grow the 3a traffic reader to read the other sources too, into `traffic.json`. One file, but a closure or flood bug
  would stop the signs' red, and it would re-read every source every minute. Undoes the reason for 3a's separate reader.
- **B. A separate issues reader.** Its own queue and dead-letter queue, run when a source's events change and every 15
  minutes in any case (closures start and end on the clock), writing `live/issues.json`. Signs and other sources cannot
  break each other; pennies a month. One more Lambda, queue and file; the page joins two files that can be a few minutes
  apart.
- C. Each collector places its own events before storing them. Stored events would carry stretch ids, but every collector
  would carry the network and flood outlines, and a placing bug would stop collecting. Stage 4 can store what B works out.

## 5. What you see

### 5.1 On the map (look A)
- **Closed now** (a mainline carriageway closure in force, 5.4): the same red hatching as "CLOSED" from a sign, on the
  same band, by the same rules (on the motorway to zoom 8.5, beside its own carriageway from 9.5). Worst wins as in 3a
  (closed, then queue, then slow), so a hatched closure beats a sign's queue on the same stretch.
- Slip-road closures, narrow lanes, speed restrictions and lane closures: nothing drawn; they show in the card. My call,
  matching 3a, where "LANE CLOSED" on a sign is roadworks and draws nothing.
- **Bad weather now** (5.5): a small round ink symbol (wind, fog, snow, rain, ice) in paper with an ink rim, set off the
  road with a thin dotted leader, one per stretch at most (the worst), from zoom 8. Far out, nothing: the red must stay
  readable.
- **Flood now** (5.6): the flood area as a pale water hatch with a thin blue outline under the roads, from zoom 8, and a
  water symbol on each stretch it touches (as weather).
- New colours: water only (hatch, outline and symbol in muted blues near `#5B8DBE`, `#3E6F9E`, `#2C557C`; to measure
  against paper and night land and record in DESIGN.md). No other colour is added.

### 5.2 The stretch card
From the mock Michael saw (2026-12-17), for a stretch with a closure:
```
+---------------------------------------------+
| M4 westbound, J12 to J11               x    |
| [hatch] Closed 21:00 to 06:00               |
| Resurfacing, carriageway closed.            |
|   National Highways closures                |
|---------------------------------------------|
| Signs: no warnings on the signs here,       |
|   checked at 22:09                          |
|---------------------------------------------|
| Also here now                               |
| Gusts up to 55 mph at 22:00.  Open-Meteo    |
| Flood alert: River Kennet at Theale.        |
|   Environment Agency                        |
|---------------------------------------------|
| Coming up, next 12 hours                    |
| Lane 1 closed 06:00 to 09:30.               |
|   National Highways closures                |
+---------------------------------------------+
```
- The heading and the swatch say the worst trouble, wherever it came from; the line under it says who says so. If the
  signs say the worst, the card reads as in 3a, and the other sources go in "Also here now".
- "Also here now" lists every other issue in force on the stretch, roadworks (narrow lanes and the like) included.
  "Coming up" lists what starts within 12 hours, soonest first; nothing coming up, no section.
- A stretch with no trouble at all still opens from a click on a closure, weather or flood symbol.
- Times in UK time, with the day when it is not today ("Closed Fri 21:00 to Sat 06:00").

### 5.3 The list
At country zoom with nothing picked (where 3a shows "Biggest hold-ups now"):
```
NOW ON THE MOTORWAYS
Closed: 14 stretches        National Highways
Floods: 4 stretches         Environment Agency
Strong gusts: 6 stretches   Open-Meteo
---------------------------
BIGGEST HOLD-UPS NOW
...
```
- One line per kind with something in it; no line for a kind with nothing. A line fits the map to its stretches (and
  flood areas). It does not fade the rest (that is the ripple's).
- A late source's line is grey and says "late, last read 14:30" (5.7).

### 5.4 Closures: what counts
- Kept from the record (the parser grows): management type (`carriagewayClosures`, `laneClosures`, `other`), status,
  start, end, description, sections' lines.
- **Mainline closure**: `carriagewayClosures` whose description does not name a slip road, exit, entry or link. Draws
  (hatched). Everything else (slip roads, lanes, `other`) is card only.
- **In force now**: status `active` and its end not passed (an `active` record past its end is not in force; my call,
  from the builder check). `suspended` is not in force. A `planned` closure whose window has started shows in the
  card as "Due now, 21:00 to 06:00, not yet confirmed" and is not drawn. My call: National Highways' own status is the
  truth, and planned overnight windows are often not used.
- **Coming up**: `planned` (or `suspended`) with a start in the next 12 hours.
- Planned closures are fetched hourly, so a closure that went active at 20:00 would draw only at 20:30. Fetching them
  every 10 minutes is the fix, but nothing fetches closures live today (staging replays, production's closures are off),
  so it waits for the switch to live closures, with the National Highways answer. My call, from the builder check; it goes
  in the launch checklist.

### 5.5 Weather: what counts
- The weather collector gets the parser it never had: per point and hour, gusts, visibility, snowfall, precipitation,
  temperature. Raw answers are still kept first, as now.
- Each stretch takes the weather point nearest its middle (my call; about 100 points for 1,031 stretches, so neighbours
  share).
- **Bad** (my call, fixed numbers with no history behind them; stage 5 learns what really slows traffic): gusts 50 mph
  or more; visibility under 200 m; any snowfall; precipitation 4 mm an hour or more; temperature at or below 0 °C with
  precipitation. The worst at a stretch wins for the symbol, in that order: snow, ice, fog, gusts, rain (my call).
- **Now** is the forecast for the current hour; **coming up** is any bad hour in the next 12, as "Gusts up to 60 mph from
  03:00". The card says these are forecasts.

### 5.6 Floods: what counts
- Only floods with a severity of alert, warning or severe warning ("Warning no longer in force" is not shown).
- Flood alert areas are large (whole river reaches), warning areas small and specific. So: warnings and severe warnings
  draw their area and a symbol on every stretch within 500 m; alerts draw no area, and a symbol only on stretches that
  pass through the outline itself. Both show in the card. The list counts stretches, as the other lines do ("Flood
  warnings: 4 stretches"). My call, from the builder check; the prototype can change it.
- Each new flood area's outline is fetched once and kept in S3 (outlines change rarely; refetched after 30 days, my
  call). A flood touches a stretch when the stretch's line passes through the outline or within 500 m of it (my call).
- Floods have no end time; they are "now" until the EA lifts them.

### 5.6a Staging's closures (Michael, 2026-12-17, option a)
- Staging replays the 2026-12-15 capture. The replay moves every closure's start and end onto today, keeping the time of
  day and the length, so staging behaves like a real night: closures go in force in the evening and "Coming up" fills.
- The capture's statuses are from 14:55 and would be wrong at other times, so the replay sets them from the shifted
  times (in its window: `active`; before it: `planned`; after it: dropped), except `suspended` stays `suspended`.
  Long-running closures keep their real span.
- Staging's closures are labelled as a replay in the card and the list line ("replayed from 15 December"), so they are
  never taken as fact. Production never replays.
- The rule in 5.4 (only `active` draws) waits on one check: does National Highways switch an overnight closure from
  `planned` to `active` when it starts? If it does not, "in force" becomes "`active`, or `planned` inside its window,
  marked unconfirmed". The check is an evening capture of the live feed; see section 8a.

### 5.7 Late sources
- Each source's freshness is in `issues.json`. Over its `overdueAfterMinutes` (registry), its issues stay but are drawn
  grey (the 3a stale hatch for closures, grey symbols), the card says "last read at 14:30", and its list line greys.

## 6. How it works

```
source collectors (unchanged schedules except planned closures) --> sources table (events, freshness)
sources table stream (event changes only) --\
EventBridge Scheduler, every 15 minutes -----+--> SQS queue --> issues reader Lambda --> live/issues.json
                                               \--after 3 failed tries--> dead-letter queue (alarm)
issues reader reads: sources table, newest weather raw answer (S3), flood outlines (S3 cache, fetched from EA when new)
page polls live/issues.json with live/latest.json and live/traffic.json, every 30 s
```

- **Trigger.** Changes to events start a run (a DynamoDB stream on the sources table, filtered so freshness writes do not
  trigger it; or another way that keeps the collectors unchanged: builder's call). Plus every 15 minutes, because "now"
  moves with the clock and weather writes no events. Runs close together are cheap to repeat: the reader always works
  from the current store, never from the message.
- **Reading, in order** (pure functions in `src/issues/`, tested on the real captures):
  1. Load events per source, weather forecasts, flood outlines.
  2. Place: closures by their description first (road, direction and junctions, as signs are placed with `parsePlace`),
     their line points second, to a carriageway's stretches within 50 m (my call); weather by nearest point; floods by
     outline.
  3. Decide now and coming up (5.4 to 5.6) against the clock.
  4. Write `live/issues.json`, `Cache-Control: max-age=30`: generated time, per source its freshness; per stretch the
     issues now and coming up (kind, source, title, start, end, value such as "55 mph"); flood outlines in view terms
     (simplified for the map); the list counts. Expected size: tens of KB gzipped; the builder measures it.
- **Unplaced issues** (a closure on an A road outside the network, a description we cannot read): counted, logged once a
  run as in 3a, and a metric. `npm run issues -- staging` prints what was placed and what was not, like `npm run messages`.
- **The page** joins the two files: band state per stretch is the worst of `traffic.json` and `issues.json`. If the two
  disagree in time, each part shows its own "read at" time.
- **Infrastructure** (CDK, for an environment with a site): the queue with dead-letter queue (3 tries), the schedule,
  the stream and its filter, the reader Lambda (least privilege: read the sources table and the weather raw prefix, read
  and write the flood-outline cache prefix, write `live/issues.json`, fetch from the EA), alarms on dead letters above 0
  and reader errors, to the existing SNS topic. Log retention 14 days, tags as everywhere. Which stack owns it is the
  builder's call, without making stacks depend on each other in a cycle (3a's note on the pipeline stack applies).
- **Cost**: the reader must not read whole closure lines every few minutes at a price that shows; a target of under
  0.50 USD a month for this stage, checked with the cost check after a week.

## 7. Finished means

- Every carriageway closure in the 2026-12-15 capture is either placed or listed as unplaced with a reason; a test holds
  the counts, so a rule change shows up as a diff. Same for floods in the fixture.
- Unit tests: mainline vs slip-road wording, now and coming up against a fixed clock (active, suspended, planned in its
  window, long spans), weather thresholds and worst-wins, nearest weather point, flood outline within 500 m, worst-wins
  between signs and closures on the page, stale sources.
- CDK tests: queue, dead-letter queue, schedule, stream filter, alarms, the reader's permissions.
- Browser tests: a closure in force draws hatched on its carriageway only (from 9.5); weather and flood symbols open
  the card; the card's "Also here now" and "Coming up"; the list lines and their fit; a late source greys.
- The smoke test checks `issues.json` was written within 20 minutes.
- Alarm drill: a poisoned message reaches the dead-letter queue and the email arrives (RUNBOOK, Drills).
- Speed on Michael's phone stays within stage 2's limits with closures, symbols and flood areas on.
- Michael sees a prototype of the symbols and flood areas on the home preview before the page is built (as 3a's bands),
  and then staging on his phone, and says it reads right.
- DESIGN.md (symbols, water colours with contrast, the card, the list), RUNBOOK (the reader, its alarms, drill), README.

## 8a. Open before the plan

- The evening capture (5.6a): two calls to the closures feed with the production key after 21:00 UK time, saved as a
  test fixture, nothing collected. Waiting for Michael's yes; without it, the plan builds the "`active` only" rule and
  the fallback behind one switch, and the first live night decides.
- SETTLED 2026-12-17 by the evening capture (`test/fixtures/closures-2026-12-17-evening.json.gz`, taken 21:40 UTC with
  Michael's yes; the 21:05 attempt failed before any call). National Highways DOES switch overnight closures from
  `planned` to `active`, but not at the published start: about when the road is actually closed. Carriageway closures in
  their window: 49 `active`, 188 `planned`, 18 `suspended`. By hours since their start: under 1 h, 0 active / 108 planned;
  1 to 2 h, 31 active / 76 planned; 2 to 3 h, 9 active / 1 planned. All closure types together: under 1 h 0 / 191,
  1 to 2 h 63 / 211, 2 to 3 h 18 / 5. So `IN_FORCE_RULE` stays `'active'`: the red band means the road is closed
  now, and a `planned` closure inside its window shows in the card as "not yet confirmed" (5.4) for the hour or two
  before the crews close it. Cost if wrong: a closure that is never switched to `active` is never drawn; the 2 to 3 h
  row says that is rare.

## 8. Left to the builder

The shapes of `issues.json` and of stored weather, the stream versus another trigger, how closure descriptions are read
(from the capture), symbol drawings within the look picked, flood outline simplification, test names, which stack owns
the reader.
