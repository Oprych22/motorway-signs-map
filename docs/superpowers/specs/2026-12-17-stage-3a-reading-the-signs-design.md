# Stage 3a: reading the signs (design)

Status: APPROVED by Michael 2026-12-17. Plan: `../plans/2026-12-17-stage-3a-reading-the-signs.md`.
Adds to `2026-12-14-motorway-signs-design.md` (goals G2 and G3, sections 5.3, 6, 7, 9) and builds on
`2026-12-16-stage-2-live-map-design.md`. Where they differ on stage 3a, this one wins.
"My call" marks a choice Claude made; Michael can overrule any of them.

## 1. Intent and why

Stage 2 shows what every sign says. Stage 3a shows what the signs mean: where the queues, hold-ups and closures are, and
how far the warning about one hold-up spreads across the country (the ripple). This is the part nobody else draws, and the
first thing a stranger should notice: red on the roads, and one tap showing 60 signs all talking about the same queue.

Stage 3 was split (Michael agreed 2026-12-17): **3a** is everything read from the signs (kinds of message, trouble on the
roads, the ripple, speeds from journey-time signs). **3b** is current issues from the other sources (closures, weather,
floods, TfL on the map and in one list); it gets its own design after 3a.

Where it runs: staging only, as in stage 2. Production signs stay off until National Highways has answered and Michael says
so; the traffic reader ships with the site and is switched on with it at launch.

## 2. Goals, non-goals, anti-goals

Goals:
- G1 Every lit message gets a kind (queue, slow, incident, closed, delay, journey time, roadworks, weather, information,
  unread). Unread messages are listed for review, never guessed.
- G2 Trouble on the roads: each stretch between junctions shows the worst trouble its signs report, on its own carriageway.
- G3 The ripple: pick a hold-up and see every sign in the country that names it.
- G4 Speeds from journey-time signs, per stretch, with the time they were read.
- G5 Honest: nothing is drawn that the signs do not say. A stretch with no warnings is "no warnings on the signs", not "clear".
- G6 Reading the traffic never stops collecting the signs, and a failure is seen and alarmed, not lost.

Non-goals: current issues from other sources (3b); history, "worse than usual" and replay (4); forecasts (5); A-road
stretches (the network is motorways and A(M) roads only, signs on A roads still show as boards); slip roads as places.

Anti-goals: a green "clear" road; a second colour that competes with the amber of the lights; red that covers the road it
describes; one direction's queue painted on both carriageways; a traffic picture newer-looking than the signs it came from.

## 3. Constraints and facts

- Everything from stage 2 (section 3 there): eu-north-1, about GBP 10 a month for the whole project, no Lambda@Edge.
- The capture of 2026-12-15 14:55 UTC (`test/fixtures/signs-2026-12-15.json.gz`): 3,890 signs, 1,032 lit, 659 distinct
  messages. Types: 629 `travelTime`, 351 `instructionOrMessage`, 52 `situationWarning`. The type does not tell the kind:
  `travelTime` also carries "A14 J55-J54 / 15 MINS DELAY".
- Most common: "QUEUE / CAUTION" 40, "Caution / [hca1]" 34, "SAFE TYRES / SAVE LIVES" 33, "QUEUE / AHEAD" 19,
  "QUEUE / AFTER JCT" 18, "REPORT OF / OBSTRUCTION" 13 (and 12 in lower case), "INCIDENT / SLOW DOWN" 9,
  "M25 J7-J5 / CONGESTION" 8, "QUEUE / ON SLIP ROAD" 8, "M62 J11-J12 / TECH REPAIRS / IN PROGRESS" 7, "FOG / SLOW DOWN" 6.
- Naming another place: 84 lit signs name a road and junctions ("M25 J7-J5 / CONGESTION"); they give no direction, the
  junction order does. Journey times come as "J41 25 MINS / J44 36 MINS", "TO J65 GATESHEAD / 20 MILES / 21 MINS",
  "TO A1 / 30 MINS", "TO M25 / 4 MINS".
- Road network `data/network.json.gz` (419 KB): 1,031 stretches with id (`M6/northbound/J41-J42`), length, line and next
  stretches. 637 of the 645 stretches signs name are covered; 8 are not (`data/network-gaps.md`), and 258 km of carriageway
  is in no stretch.
- The collector writes `live/latest.json` (lit signs) every minute and `live/signs-<hash>.json` (fixed facts) when they
  change, into the site bucket. Staging replays two captures, so about 50 signs alternate every minute.
- Symbol codes such as `[hca1]` have no known meaning; they are ignored when reading a message.

## 4. Approaches (Michael picked C, 2026-12-17)

- A. The collector reads the traffic too, in the same Lambda. Fewest parts, but a bug in reading could stop collecting.
- B. The browser reads the traffic. No backend change, but the rules would be written again on the server for stages 4
  and 5, and phones would download the network. Dropped.
- **C. A separate traffic reader behind a queue.** Collecting never depends on it; a message it cannot handle waits in a
  dead-letter queue with an alarm instead of being lost; the stage 4 history writer hangs off the same flow. One more
  Lambda, one queue and two alarms, pennies a month. The original design already planned dead-letter alarms.

## 5. What you see

### 5.1 Trouble on the roads
- Only trouble is drawn, in alert red #C8102E, the colour the design already keeps for trouble. Three patterns:
  **solid** queue; **dashed** slow (congestion, delays, incidents, "slow down"); **hatched** closed. Where several apply, the
  worst wins: closed, then queue, then slow.
- A band beside the carriageway, on the left of travel (the hard-shoulder side, where the markers already stand), never on
  top of the road. Each carriageway has its own, so the M6 southbound queue does not touch the northbound side.
- A stretch with no warnings keeps its atlas blue. Nothing is drawn for "fine".
- Which kinds draw: queue (solid), closed (hatched), and slow, incident and delay (dashed). Any message with "slow down" in
  it counts as slow, so "FOG / SLOW DOWN" is dashed. Roadworks, weather, information and journey times draw nothing; they
  show in the stretch card. My call, from the builder check.
- Changed by Michael at the band checkpoint, 2026-12-17: zoomed out (to zoom 8.5) the red lies ON the motorway, wider
  than the road and over both carriageways, which are too close to tell apart there; from zoom 9.5 it is beside its own
  carriageway as above. The anti-goals "red that covers the road" and "one direction's queue on both carriageways" hold
  from zoom 9.5 only. Widths in DESIGN.md.
- (Before that change:) At country zoom the bands are thin and the lights stay as they are; zoomed in, bands widen. Exact widths and the
  dash and hatch sizes are settled on a prototype Michael reacts to before the page is built (as in stage 2), then go in
  DESIGN.md with their contrast measured, day and night.

### 5.1a Smaller boards (Michael, 2026-12-17: "much smaller")
- Today the list on the right draws boards at 3 pixels a dot (4 from 100rem wide) in a 25rem column (32.5rem), and the
  close-up at the bottom left at up to 5 pixels a dot (6) in a 40rem inset (48rem).
- Proposed: the list at 2 pixels a dot at every width, in a column of about 17rem; the close-up at up to 3 pixels a dot,
  in an inset of about 24rem. The map gets the room. Phones follow the same sizes in the sheet. Exact numbers are settled
  on the prototype (5.1) with Michael, then in DESIGN.md. The stretch card uses the same smaller inset.
- Still whole pixels a dot, so boards stay sharp and keep their real difference in width; nothing is cut.

### 5.2 A stretch
- Trouble on a stretch comes from two kinds of sign: those standing on it (from the sign forward, section 6 step 3) and
  those anywhere that name it ("M25 J7-J5 / CONGESTION"), which paint the whole named run (Michael, 2026-12-17). The worst
  of all of them wins.
- Tapping a band opens the stretch card, in the place of the sign close-up (bottom left inset on wide screens, in the
  list's place on phones):
  ```
  +---------------------------------------------+
  | M25 anticlockwise, J7 to J5            x    |
  | Queue  (solid red swatch)                   |
  | 4 signs here, named on 8 more, since 15:32  |
  | [LED board] [LED board]  ...                |
  | About 23 mph, from journey times at 15:47   |
  | Named on 66 signs across England  [Show]    |
  +---------------------------------------------+
  ```
- "Since" is the earliest set time of the signs that set it. Every time says it was read from signs.
- A stretch with no warnings says "No warnings on the signs here", with the last check time, and its speed if known.
- Links: a stretch has its own address (`#stretch=M25/anticlockwise/J7-J5`), like a sign in stage 2.

### 5.3 The ripple
- A hold-up is a stretch (or run of stretches) that other signs name with trouble (a kind that draws, 5.1). A named
  roadworks message ("M62 J11-J12 / TECH REPAIRS") is not a hold-up. Named runs on the same carriageway that touch or
  overlap are one hold-up, so "M25 J7-J5", "J7-J6" and "J6-J5" together are one; its count is every sign naming any part.
  My call, from the builder check. "Show" on its card, or "Show the hold-up" on the
  close-up of a sign that names one, starts the ripple: everything else fades, the hold-up's stretches and every sign that
  names it stay bright with the black and white frame a picked sign has now, and the map fits them all in view.
- The list shows those signs' boards, nearest the hold-up first. Escape, the close button or Back ends it.
- At country zoom with nothing picked, the list's heading changes from "newest messages" to "biggest hold-ups now": the
  hold-ups named by the most signs, then the newest messages as today. My call: it gives a stranger the ripple in one tap.
- Address: `#holdup=` and the id of the stretch where the hold-up starts; any stretch in a hold-up opens that hold-up,
  so a link survives the hold-up growing. When it has cleared, the link opens the stretch with "This hold-up has cleared".

### 5.4 Speeds
- From journey-time signs: road distance from the sign to the named junction, over the minutes. Between two named
  junctions on one sign ("J41 25 MINS / J44 36 MINS"), the difference gives the speed of that part alone; the shortest
  part that covers a stretch wins. Shown in the stretch card, never as a colour of its own.
- A stretch turns "slow" (dashed) from speeds only when its average is under 40 mph. My call: there is no history yet to say
  what is usual; stage 4 replaces the fixed number with "slower than usual for this hour".
- Targets that are not a junction of the same road ("TO A1", "TO M25") are used when the network ends at that road
  (a stretch whose end is named after it); otherwise skipped. Distances given on the sign ("20 MILES") win over ours.

## 6. How it works

```
collector (every minute) --writes--> site bucket: live/latest.json, live/signs-<hash>.json
site bucket --object created live/latest.json--> EventBridge rule --> SQS queue --> traffic reader Lambda --> live/traffic.json
                                                     \--after 3 failed tries--> dead-letter queue (alarm)
page polls live/latest.json and live/traffic.json every 30 s
```

- **Trigger.** S3 sends the bucket's events to EventBridge; a rule for `live/latest.json` puts them on the queue. My call:
  the collector does not change at all, and the reader works the same way on staging's replay and on production. Not
  picked: the collector sending its own message (it would have to know the reader exists); a direct S3 notification to the
  queue (the CDK stacks would depend on each other, see Infrastructure).
- **Input.** The reader reads the newest `latest.json` and the facts file it names, not the message's copy, so messages out
  of order or repeated do no harm. It skips work when `changedAt` matches the `traffic.json` it last wrote, and never
  writes a `traffic.json` based on an older `changedAt` than the one there.
- **No table yet.** Every sign carries its set time, so the picture is worked out fresh from all lit signs each time. My
  call: a table of stretch states is added in stage 4, where history needs to know when a state changed and something reads
  it. (This corrects what Claude said in conversation on 2026-12-17.)
- **Network.** Bundled with the Lambda from `data/network.json.gz`, so the reader and the network it was tested with ship
  together.
- **Reading, in order** (pure functions in `src/traffic/`, tested on the real capture):
  1. Kind of each message, by rules over the text with symbol codes taken out (section 2, G1).
  2. Place of each sign: its stretch from `place` (the existing `parsePlace` and network), and how far along it.
  3. Local trouble applies from the sign forward to the end of its stretch; "AFTER JCT" applies to the next stretch
     instead; "ON SLIP ROAD" marks nothing on the main road and shows only in the card. My call: a sign warns about
     what is ahead of it, not behind.
  4. Named places ("M25 J7-J5") become the run of stretches from the first junction to the second on that road; the order
     gives the direction. If no run exists in either direction the message counts as unread for placing.
  5. Hold-ups: named runs, with every sign naming them, and local trouble on those stretches.
  6. Speeds (section 5.4).
- **Output** `live/traffic.json`, `Cache-Control: max-age=30`: `basedOn` (the `changedAt` it was read from), per stretch
  with trouble or a speed: state, from where along it, sign ids, since, speed and when; hold-ups with their stretches and
  sign ids; counts of unread messages. Geometry is not in it: stretch lines go into the map tiles once (a `stretches` layer
  with the stretch id), and the page paints them by id. Expected size a few KB gzipped.
- **Unread messages.** The reader logs each distinct unread message once per run and sends a count as a metric.
  `npm run messages -- staging` prints the kinds of every lit message and the unread ones, from the live files.
- **Signs on no stretch** (the 8 gaps and the 258 km): still boards and lights; their trouble cannot be drawn, and their
  card says so. The gaps file gets their count.
- **Infrastructure** (CDK, in the pipeline stack, which already depends on the site stack and owns the alerts topic;
  created only for an environment that has a site): the queue with a dead-letter queue
  (3 tries), the reader Lambda (least privilege: read `live/latest.json` and `live/signs-*`, write `live/traffic.json`),
  alarms on dead letters above 0 and on reader errors, to the existing SNS topic. Log retention 14 days, tags as everywhere.
- **Page.** Polls `traffic.json` with `latest.json`. If `basedOn` is older than the signs on show by more than 5 minutes, the
  bands go grey-hatched and the status line says "Traffic last read at 15:32". My call: the page never shows a traffic
  picture as newer than it is (stage 2 goal G4).

## 7. Finished means

- Every one of the 659 distinct messages in the capture has a kind or is unread on purpose; a test holds the list, so a
  rule change shows up as a diff.
- Unit tests: kinds, placing, "after junction", named runs in both directions, hold-ups, speeds, the worst-wins rule, the
  older-`basedOn` guard. CDK tests: queue, dead-letter queue, alarms, the reader's permissions.
- Browser tests: bands appear for a known capture; a stretch link and a hold-up link open; the ripple fades the rest and
  Back ends it; stale traffic shows as stale.
- The smoke test checks `traffic.json` is based on the current `latest.json` within 5 minutes.
- Alarm drill: a poisoned message reaches the dead-letter queue and the alarm email arrives (RUNBOOK, Drills).
- Speed on Michael's phone stays within stage 2's limits with bands and the ripple on (frames 95% within 20 ms; detail
  within 500 ms on wifi).
- Michael has seen the prototype of the bands and the ripple, and the page on staging, and says it reads right.
- DESIGN.md, RUNBOOK (the reader, its alarms, the launch checklist), README updated.

## 8. Left to the builder

The exact message rules (from the capture), the shape of `traffic.json`, how stretch ids are matched in the map style,
the band widths and patterns within what Michael approves, test names, and how "how far along" is measured.
