# Stage 4: history, problem areas and replay (design)

Status: APPROVED by Michael 2026-12-18. Covers G4 of `2026-12-14-motorway-signs-design.md`, section 5.4.
"My call" marks what Claude decided; everything else is Michael's choice in conversation or already in an approved design.

## 1. Intent and why

The site shows now. Stage 4 makes it remember: play any past day back on the map, see which stretches queue most and
when, and see whether a queue now is unusual. Nobody else keeps a history of what the signs said. It is for the same three people
as the rest: a stranger who enjoys watching a jam grow and clear, builders and employers who see a finished product, and
Michael, who learns how a real company keeps and queries history. Stage 5 (forecasts) needs the same store.

## 2. What was measured (production, 2026-12-18, 11:14 to 20:22 UTC)

- National Highways publishes in batches. The collector checks every minute but keeps a snapshot only when something
  changed: 114 snapshots in 9 hours, 3 to 6 minutes apart in practice (gaps: 4 min 24 times, 5 min 67, 6 min 19, 1 min 3). Nights are not measured yet.
- Reading all 114 with today's code took 9 seconds on the server, about 80 ms each. A snapshot is about 0.25 MB.
- Changes of sign text for those 9 hours: 0.6 MB compressed. All changes, set times included, with stretch states: 1.4 MB.
  So a whole day is one to a few MB, not "under 1 MB" as Claude first said. Hence hour files (5.2).
- One issues picture from real closures: 15 KB compressed.
- **"Slow" does not rank stretches well.** 27 stretches showed queue or slow for more than 8 of the 9 hours. Among them:
  M180 J2-J1, only because "REPORT OF PEDESTRIANS" stayed up all day; M6 J18-J16, "DELAYS" all day; M62 J21-J22, only
  from journey times under 40 mph. Queue signs alone do better.
- **Some queue signs are stuck.** Most queue messages are set again within 10 minutes, but six were 6 days old or more:
  M60/9517B has said "QUEUE AHEAD" since 30 September, M67/8413B since 12 December. Each paints its stretch red on the
  live map today. Of the others, the oldest was set the same morning. Without the six, the top is M25 anti-clockwise J13-J12
  (8.1 h, its signs set again 30 to 56 times), M25 anti-clockwise J3-J2 (6.6 h) and M4 eastbound J3-J2 (6.6 h).
- Production collects signs, closures, floods and bank holidays. It does NOT collect weather: Michael is for it
  (2026-12-18), but whether Open-Meteo's free, non-commercial service allows a site with a Bromputers credit has to be asked first.
- Staging plays two recordings in turn and deletes raw snapshots after 14 days, so its history has no meaning; it only
  proves that the parts work.

## 3. Goals, non-goals, anti-goals

Goals:
- H1 Replay on the map, for any time since 2026-12-18 11:14 UTC, up to about 15 minutes ago.
- H2 A Problem areas page: stretches ranked, and a week grid (hour by weekday) for each.
- H3 "Busier than usual" in the live stretch card, when there is enough history to say so.
- H4 History can always be made again from the raw snapshots, after a loss or a better reading rule.

Non-goals:
- Changing when a stretch turns "slow" from the fixed 40 mph to "slower than usual" (promised to stage 4 by 3a, 5.4).
  My call: it cannot be checked without weeks of speeds. Follow-up once H3 has data. Nothing is lost: speeds can be
  rebuilt from the snapshots.
- Forecasts (stage 5); one sign's diary; history for A roads; downloads; an API. My call: files do for all of H1 to H3.
- A history of flood areas' outlines: replay uses the outline cached today.

Anti-goals:
- A past moment that could be mistaken for now.
- "Usual" claimed from too few weeks, or numbers without the number of days behind them.
- Time without data counted as quiet.
- Two ways of making history that can disagree.
- A sign nobody switched off at the top of the list.

## 4. Approaches (Michael picked B, 2026-12-18)

- A. Record as it happens: a Lambda on the live flow, Amazon Data Firehose into S3. Replay up to the minute, but a second
  tool is still needed for backfill, restore and changed rules, and the two must agree. This is what 3a assumed.
- **B. Rebuild from the snapshots.** Every 15 minutes a job puts the newest snapshots through the reading code of the live
  map and writes history files; Athena adds them up each night. One path for the daily run, backfill, restore and
  changed rules. Replay is up to 15 minutes behind, which the live map covers.
- C. As B, adding up in Lambda code instead of Athena. Cheapest; teaches less, and stage 5 wants queries anyway.

Where it shows (Michael picked layout C of three mockups): replay on the live map, problem areas on their own page.

## 5. How it works

```
raw bucket: raw/signs, raw/closures-*, raw/floods, raw/weather (if collected)
   | every 15 minutes: this UTC hour and the one before, made again in full
   v
history Lambda --> raw bucket  history/spans/..., history/coverage/...   (for Athena)
               \-> site bucket history/replay/2026-12-18/17.json, history/days.json   (for the page)
   | every night at 04:30 UK time
   v
nightly Lambda --> Athena --> site bucket history/areas.json, history/week.json
```

### 5.1 The history job
- **It works by whole UTC hours and overwrites them.** One hour in, the same files out, with no state of its own. Running an hour
  twice does no harm. The 15-minute run makes the current hour and the one before; a script gives it any range of hours.
- **The same code as the live map**: `parsePages`, `liveFiles`, `readTraffic`, `readIssues`. Nothing is read in a second way.
- An hour starts from the newest snapshot before it, so each file stands alone.
- Issues are worked out at each quarter hour from the newest raw answers at that time, as the live reader does; a source's freshness is
  the time of its raw answer. Flood outlines come from the cache only: the history job never calls another service.
- **Time without data.** In the raw bucket, a feed that did not change and a collector that was off look the same. So the
  collector also keeps a small lasting record of each good check. A snapshot holds for as long as checks went on; from 5 minutes
  without one, the time is "not known": never counted as clear, and a gap in replay. This is the only change to collecting. It
  comes first and goes to production on its own, and a failure to write it never stops a run. The checks since 11:14 on
  2026-12-18 are in the collector's logs, kept 14 days: they are copied over before 1 January 2027.
- **Stuck signs.** A queue or slow message set more than 12 hours ago paints nothing. The rule goes in the shared reader, so the
  live map stops showing those queues too; the sign itself still shows its board. Closures are left alone, as they can rightly last
  for days. My call; measured for queues only, so slow messages are checked on a full day before it goes live.
- **Rule changes.** Each file carries the version of the reading rules. After a change that matters, the script makes past days again
  (RUNBOOK): about 2 seconds of work an hour of history.
- Backfill from 2026-12-18 11:14 UTC is the same script, run once after the first production deploy.

### 5.2 Files
- **Replay, one file per UTC hour:** the full picture at its start, then the changes at each snapshot: signs, stretches,
  hold-ups and issues. About 100 to 250 KB compressed. A phone loads only the hours it plays. `days.json` lists the days,
  their gaps and how many stretches were queueing through each day, for the time bar.
- **Spans, for Athena:** one row per stretch, state (`queue`, `slow`, `closed`) and time, cut at the hour, with what caused
  it (sign kind, or journey times only). **Coverage:** minutes known per hour. Compressed JSON lines in folders by UTC date, with Glue
  tables using partition projection, so no crawler. My call: JSON rather than Parquet, as a year is small.
- **Nightly results:** `areas.json` (the ranking) and `week.json` (the week grids and what H3 needs), one file each for all stretches.
- Everything people see is in UK time, also across the clock changes; everything stored is in UTC.

### 5.3 What is counted
- **Hours queued** ranks the list: time when the live map would paint the stretch as a queue. CHANGED from what Michael
  agreed ("a queue or slow traffic"), because of section 2. Slow time stands beside it and does not rank. Confirmed
  by him 2026-12-18.
- **Times queued:** queues of 10 minutes or more on a stretch; two less than 15 minutes apart are one. Shown with the longest. Not
  called hold-ups: on the map that word means a group of stretches named by other signs.
- **Closures never count as queueing.** While signs say closed, the reader keeps only that, so a queue there is not counted. My call.
  Their own figure: "Closed on 6 days", days with a closure in force, from the signs or National Highways.
- The period is the last 28 days, or all days until there are 28. Figures are per week from 7 days on, and before that plain totals.
- One row is one junction-to-junction stretch in one direction. My call: the mockup joined M25 J16-J12, but cards, links
  and grids are all per stretch.

### 5.4 "Usual" (H3)
- For a stretch, weekday and UK hour: on how many of the last 8 such days did it queue for 10 minutes or more in that hour?
- Days that do not count: bank holidays, 21 December to 3 January, and hours less than 45 minutes known.
- Nothing is said until 4 days count. With Christmas left out, the first lines appear around 29 January 2027 for Fridays and
  1 February for Mondays. My call; counting Christmas would make every January Monday look "busier than usual".
- The card gives the count, so anyone can judge: "Busier than usual: queued on 1 of the last 5 Mondays at 17:00". Queueing
  now, and queued on fewer than half: "Busier than usual". On half or more: "Usual for a Monday at 17:00". Not queueing
  now, but queued on more than half: "Quieter than usual". Otherwise nothing.
- No line while the stretch is closed, on a bank holiday or from 21 December to 3 January, and none if `week.json` is more than 3 days old.

## 6. What you see

### 6.1 Replay
```
+--------------------------------------------------------+
| Motorway signs  [Map] [Problem areas]   Replay, not live|
|   (the map as it was: lights, boards, bands, symbols)  |
| [>] < Fri 18 Dec >  __..||||.._______////____  17:42 [Back to live] |
+--------------------------------------------------------+
```
- The bar rests at "Live" and the map is as today. Dragging it, pressing play or opening a link with a time starts replay.
- One bar is one UK day. Above the track, how many stretches queued through the day; hatched where nothing is known. The day
  before and after, and a date picker.
- The map moves in National Highways' own steps, about every 5 minutes: nothing is made up between two. Play runs an hour
  in about 3 seconds and loads the next hour in time. My call.
- While replaying, the heading, the bar and the age line all say it is the past, live checks stop, and "Back to live" is always
  there. Signs, cards, hold-ups and the ripple work as they do live, with times as of the moment shown.
- The address holds the moment (UTC), beside the place and the open sign: `#at=2026-12-18T17:42Z&map=...`. A time without data
  goes to the nearest with it, and says so.
- On phones the bar is behind a clock button, above the sheet, so the map keeps its room. Keyboard: arrow keys step, Space plays.
- It shows what was collected at the time. Without weather collected, there is none to replay.

### 6.2 Problem areas (`/problem-areas.html`)
- Heading, then "From 18 days of signs, since 18 December 2026". Under 28 days: "Early figures: one bad week still counts for a lot".
- The ranked list, 25 rows and "Show more": stretch, hours queued, times queued, longest, slow hours, closed days. A road can be picked.
- A row opens its week grid: 7 days by 24 hours in UK time, darker is more queueing; hatched where nothing is known yet. Every
  cell can be read as text. "Replay the longest" opens the map at that moment; "See it on the map" opens its card.
- One line says how it is made: "Read from what the signs said. Queue messages older than 12 hours are left out."
- Link: `/problem-areas.html#stretch=...`. The card's "When it usually queues" leads here.

### 6.3 Look
The road atlas of DESIGN.md: its type, colours and red for trouble only, day and night. The grid is shades of that red on paper. The
`distinctive-frontend-design` skill is followed. The time bar on a phone and the Problem areas page go to Michael on the home
preview, with real production days, before they are finished.

## 7. Running it

- **Infrastructure.** A history stack per environment: two Lambdas, their schedules, Glue tables, an Athena workgroup with a limit on
  how much a query may read. History lives in the raw bucket under `history/`, outside the `raw/` lifecycle rule; staging's
  goes after 14 days. Athena's own results go after 7 days. Each Lambda may reach only its own prefixes.
- **A switch.** `history` in `infra/config.ts`, per environment. Off: no bar, no page, no files served. Storing is "fine for
  now" (Michael, 2026-12-18); their exact words are not in the repo, and nothing settles showing history publicly. While
  production is behind its password it is on. RUNBOOK Launch gains a step: without a yes to public history, launch with it off.
- **Alarms,** by email as the others: no history written for an hour; the nightly job failed. A failure there touches neither
  collecting nor the live map.
- **Restore.** History is remade from raw. The drill: delete one day of production history, make it again, compare.
- **Cost,** estimated: under 1 USD a month for both environments. Checked a week after production.

## 8. Testing

- Reading an hour, gaps, stuck signs, spans, times queued, "usual", UK time and both clock changes: pure functions, tests first.
- The key test: at every snapshot of a saved hour, the picture rebuilt from a replay file equals what the live code makes of that
  snapshot. The SQL is checked on staging against the same sums done in code for one day.
- Browser tests: drag, play, back to live, links, a gap, the page and its grid, keyboard, axe, and that replay never looks live.
- Speed: on a phone the existing limits also hold while playing; in CI playing has a limit of its own (changed 2026-12-19: the first
  one was measured without playing); moving to an hour not loaded yet shows it within 1 second on wifi.
- Michael's check on his phone, on production: staging's recordings have nothing worth replaying.
- "Busier than usual" ships with the stage, proven on made-up history. The stage closes without it being seen for real; a
  dated check in the README on 2027-02-01 does that.

## 9. Left to the builder

File shapes, SQL, Lambda sizes, how long files are cached, how the page shares code between live and replay, component layout, wording
not quoted here.
