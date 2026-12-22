# Motorway signs: England's traffic, read off the signs (design)

Status: APPROVED by Michael 2026-12-14. AMENDED 2026-12-15 (many sources, travel time prediction, full
journeys later), amendment APPROVED by Michael 2026-12-15. Page visuals to be prototyped before the build
plan. Working name only; the public name is open.

## 1. Intent and why

A public website where you watch England's motorway traffic jams form, spread and clear, read off the
electronic motorway signs themselves (National Highways' variable message signs, VMS). Every lit sign is
drawn as the real amber LED board on a road-atlas map, updating every few minutes, with the traffic
picture that the signs imply, the "ripple" of signs warning about one hold-up, a forecast of where a
growing queue will reach, and a history that shows where the problem areas are.

Three audiences (Michael's words, 2026-12-14):
1. A stranger who stumbles on it and thinks "wow, this is great". The wow comes from the live, moving
   map and the signs looking like the real thing, not from reading about architecture.
2. Builders and employers: "I'd love to build something like this", "this person makes finished,
   good-looking products". The finish matters as much as the wiring.
3. Michael himself: the backend is how he learns what each piece of a real company's system is and why
   it exists (testing, auth, background processing, backups, IaC, CI/CD, monitoring).

Why this subject: the brief was live data in the spirit of Flightradar24, ideally data no site shows
well. Research on 2026-12-14 (README "Data source" and "Competitor check") found that EV chargers,
fuel prices and roadworks/closures all gained good public sites in 2026 (ChargerStatus, Fuel Finder
sites, liveroad.app). Nobody shows the motorway signs as a public, explorable map, nobody draws the
ripple, and nobody keeps a history of what the signs said. The signs also change a lot: measured at the
Monday evening peak, 825 of 4,256 signs changed in 31 minutes and one publication batch moved 567 signs.

## 2. Goals, non-goals, anti-goals

Goals (first release, in this order of importance):
- G1 Live map: every sign on a road-atlas map, lit ones drawn as real LED boards (housing, black face,
  amber dot matrix with unlit dots), readable when zoomed in; click for a full-size close-up on a gantry.
- G2 Traffic read off the signs: each stretch between junctions coloured by what its signs say
  (queue, incident, closed, clear), and live travel times and average speeds from journey-time signs.
- G3 The ripple: pick a hold-up and see every sign in the country warning about it.
- G4 History and problem areas: which stretches queue most, at what hours and days, for how long, and
  whether now is worse than usual; a replay of any past day.
- G5 Queue forecast: for a growing queue, how fast it is spreading back and roughly where it will reach
  next, clearly labelled as an estimate.
- G7 Travel time prediction (Michael, 2026-12-15): combine as many useful sources as possible to predict
  travel times accurately. First per stretch ("M6 J19 to J16: 25 min now, about 40 by 17:30"), with a
  range, and with the measured accuracy published on the site.
- G8 Current issues (Michael, 2026-12-15): one list and map layer of what is affecting the roads now
  (queues, incidents, closures, severe weather, floods), merged across sources, each naming its source.
- G9 Full journeys, A to B at a chosen departure time (Michael, 2026-12-15: "at some point"). Not in the
  first release, but the data model is built for it from stage 1 (section 5.7).
- G6 The system is run the way a real company would run it (section 7), at under about GBP 10 a month.

Non-goals (first release):
- A general roadworks map (liveroad.app does that well). Since 2026-12-22 local roadworks are a quiet layer close in, on Michael's word:
  2026-12-22-local-roadworks-design.md. Closures are used to explain traffic and to
  predict it: a thin hatched line when zoomed in, and a "Likely cause" line on the stretch page.
- Full A-to-B journeys (G9): a later stage, not dropped.
- User accounts, saved commutes and alerts. Planned for a later stage (section 9). This is Claude's call
  to keep the first release focused; Michael listed auth in the brief, so it is the first thing added after.
- Scotland, Wales, Northern Ireland, local roads. The data covers England's motorways and major A roads.
- Traffic states, speeds, ripple and history for A roads. First release reads traffic on motorways and
  A(M) roads only, where signs are described by junction numbers. A-road signs still appear on the map
  as boards. A-road stretches (described by road names, e.g. the A12) come later. Claude's call, from
  the builder check.
- Mobile apps. The website works well on a phone.
- Paid traffic data (TomTom, HERE): costs, terms usually forbid storing, and every traffic map already
  uses it.

Anti-goals (would make it a failure even if it works):
- Half-wired features added so they can be listed. Every piece works for real and is connected.
- Running costs creeping up unnoticed.
- Presenting inferred traffic as fact. Inferred states and forecasts are labelled as read from signs or
  estimated, with the time they were set.
- Breaching the data licence (attribution missing, or storing history National Highways objects to).
- A generic look. The road-atlas direction from the spike stands (section 6).

## 3. Constraints

Data source: National Highways Digital VMS API (checked hands-on 2026-12-14)
- `GET https://api.data.nationalhighways.co.uk/dvms/v1.0/vms`, header `Ocp-Apim-Subscription-Key`,
  `X-Response-MediaType: application/json`, DATEX II 3.4 shaped JSON. Spec: `~/shots/digital-variable-message-signs-v1.json`
  (copy it into the repo as `docs/data/dvms-openapi.json` when building).
- CORRECTED 2026-12-15: about 3,890 real signs. The feed repeats some (4,259 records, 307 ids repeated with
  identical content), so de-duplicate by id; counts elsewhere in this doc that say 4,256 are records.
- 4,256 records in 5 pages of 1,000 (`x-next` header carries `PageCursor`), about 4.6 MB, 0.1 s a page.
- Rate limit 10 calls per minute per key. A full snapshot is 5 calls, so at most one snapshot a minute.
- `modifiedSinceDateTime` does not filter in practice: always take full snapshots and diff ourselves.
- NH publishes in batches every few minutes (two identical minutes, then hundreds of changes at once).
- Each sign: id (`externalIdentifier`, e.g. `M5/8444B`), lat/long, road, direction, description
  ("M5 northbound between J19 and J18"), size ("4x15 Characters"), message lines, `timeLastSet`,
  `messageInformationType` (instructionOrMessage, travelTime, situationWarning).
- Some "instructional" messages are excluded by NH (speed limits, lane closures likely). Codes like
  `[hca1]` appear inside text (symbols; meaning unknown, to find out).
- Licence: OGL v2 based. Publishing, including commercially, is allowed with the attribution
  "Powered by National Highways' Transport Data Feeds" and their branding rules. Clause 21(e) bars
  "trawling, data mining and screen scraping" without a written licence: Michael emails NH to confirm
  that keeping a history of sign messages is fine before the history goes public (section 9).
  (Since 2026-12-19: the clause is gone from the licence, see https://developer.data.nationalhighways.co.uk/terms.)
- The key lives in `.env` locally (gitignored) and in SSM Parameter Store as a SecureString in AWS.
  It was pasted in chat once: regenerate it before first deploy.

Other data
- NH Road and Lane Closures v2 (`/roads/v2.0/closures`, same key): closures with real line geometry.
  Checked 2026-12-15: `?closureType=planned` gave 424 situations in 2 pages (6.9 MB);
  `?closureType=unplanned` gave 1. "Unplanned" covers closures set on signs and signals, not all incidents.
- NH Speed Managed Areas v1.0: temporary speed limits, planned and unplanned. Listed in NH's changelog;
  endpoint NOT tested.
- The 10 calls a minute limit is per key and shared by all NH feeds. Signs take 5. Unplanned closures and
  speed limits alternate (one call a minute); planned closures hourly, in a minute when neither runs.
- Journey times on signs (2026-12-15, 14:55): 629 signs showed minutes, about 1,190 times on 34 roads
  (M1 134, M6 87, M25 54, A1(M) 51; repeats removed); some are delays, not journey times. These are what predictions are
  trained and scored on. They are NH's own estimates, so accuracy means "against NH's signs", and is
  described that way on the site. Roads without them get no travel time prediction at first.
- Weather: Open-Meteo (UK Met Office model; rain, visibility, gusts, snow, temperature), tested, no key.
  Free tier is NON-COMMERCIAL only, under 10,000 calls a day, CC-BY 4.0: check that a site with a
  Bromputers credit qualifies. Met Office DataHub's free plan (360 calls a day) is the fallback.
  About 100 points along the network, every 30 minutes.
- Severe conditions: Met Office warnings RSS and Environment Agency flood API (OGL). Both respond.
- TfL road disruption API: responds without a key; used only for London roads feeding the M25.
- Calendar: GOV.UK bank holidays (tested). School holidays and large events: no source chosen yet.
- TomTom: optional gap filler. 20,000 free flow calls a month; storage and training terms NOT confirmed,
  so not used unless they are.
- Road geometry and junction positions: OpenStreetMap (`highway=motorway`, `highway=motorway_junction`
  with `ref`), ODbL, attribution required. Used for road lines, junction positions, and distances
  between junctions (needed for speeds).
- NTIS (live speeds, flows, incidents): exists (contract extended to 2027) but the sign-up page is gone
  (404 on 2026-12-15); access route unknown, ask in the email to NH. Not in the first release; the design keeps a
  slot for a second source.
- WebTRIS: historic loop counts, no data after 30 June 2026 as of 2026-12-14. Not used.

Platform (Michael, 2026-12-14)
- AWS, single project, region eu-north-1 only (the "new AWS experience": no other Regions, no
  Lambda@Edge, no StackSets; CloudFront is allowed). Account on the paid plan with shared credits.
- Budget: under about GBP 10 a month. AWS Budgets alarm and a spend limit set before the first deploy.
  Avoid: NAT gateways, always-on databases (RDS, Aurora), OpenSearch, verbose log retention.
- CloudFront custom domains work in this project: ACM certificates in us-east-1 are already issued and
  in use for bromputers.co.uk subdomains (checked 2026-12-14).
- Infrastructure as code with AWS CDK. No click-ops.

Repo and process
- GitHub repo: PRIVATE for now (Michael, 2026-12-14), on Michael's account. CI/CD on GitHub Actions
  with OIDC into AWS (no long-lived keys). Private repos on a personal plan get no free required-reviewer
  environments and capped Actions minutes, so: production deploys run only from a manual
  `workflow_dispatch` (or a release tag) after staging is green, and the nightly contract test runs in
  AWS (scheduled Lambda), not in Actions, to save minutes. Keep it clean enough to go public later.
- Address: a subdomain of bromputers.co.uk (Michael, 2026-12-14); `signs.bromputers.co.uk` is Claude's
  pick of name (free as of 2026-12-14), staging at `signs-staging.bromputers.co.uk`. DNS for
  bromputers.co.uk is on Cloudflare: the ACM (us-east-1) validation records and the CNAME to CloudFront
  are added in Cloudflare (scripted through the Cloudflare API or by hand, written in the RUNBOOK);
  Cloudflare proxy off (DNS only) so CloudFront serves TLS.
- Bromputers rules: anything with a URL goes into `~/code/site-monitor/sites.yaml` in the same session;
  the footer carries "Website built and run by Bromputers" (Michael's rule for every site; assumed to
  apply since it lives on the Bromputers domain; his to overrule).

## 4. Approaches (picked: A)

- **A. Event-driven serverless pipeline (picked by Michael, 2026-12-14).** Scheduled Lambda collects
  every minute; raw snapshots to S3; current state in DynamoDB; changes onto a queue for downstream
  functions; history as day-partitioned files in S3 queried with Athena; static site on S3 +
  CloudFront reading a "latest" file republished every minute; small API for history views.
  A few pounds a month, most AWS breadth, every piece has a job. Trade-off: more moving parts; visitors
  see updates within about a minute (NH itself only publishes every few minutes).
- B. One small always-on server (EC2 or a container) with PostgreSQL/TimescaleDB and websockets.
  Simpler to reason about, plain SQL for history; GBP 15-30 a month idle, self-patched, teaches classic
  ops rather than AWS. Not picked.
- C. Managed relational database (RDS, Aurora Serverless v2). GBP 40+ a month idle. Ruled out on cost.
  Also ruled out: all history in DynamoDB (analysis queries awkward and costly).

## 5. How it works

### 5.1 Collector (every minute)
EventBridge Scheduler triggers the collector Lambda every minute. It fetches all pages (sequentially,
within the rate limit), validates the shape, and:
1. Writes the raw snapshot, gzipped, to S3 `raw/yyyy/mm/dd/HHMM.json.gz` (the untouched record;
   everything else can be rebuilt from it). If the snapshot's content is identical to the previous one
   (NH had not republished), it records only a heartbeat, not a new raw file.
2. Diffs against current state (DynamoDB table `SignState`, one item per sign) and writes the
   differences: sign switched on, off, or changed message, with the old and new message and both times.
3. Puts the change events on a queue (SQS, or EventBridge bus; builder's call) and updates `SignState`.
4. Publishes `live/latest.json` (all lit signs plus derived traffic state, compact) to S3 behind
   CloudFront with a short cache (about 30 s).
Failures: retries with backoff inside the rate limit; a failed page fails the whole snapshot (never a
partial diff). A dead-letter queue catches events that keep failing downstream.

Other sources get one small collector each, on their own schedule, with the same rules: raw response
to S3 first, then a common "road event" record (source, type, place, start, end, time seen). One source
failing never stops the others; the site shows which are stale. Weather forecasts are kept as issued, so
a model is only ever trained on what was known at the time.

### 5.2 Reference data (rare)
Sign registry (static attributes of each sign: position, road, direction, size, description) is
refreshed from snapshots; new or moved signs are noticed. Road geometry and junctions come from an
OpenStreetMap extract (Overpass or Geofabrik England), processed into: road lines for the map,
junction points per road and carriageway, and distances along the road between junctions. Rebuilt by a
monthly job or by hand; stored in S3.

### 5.3 Reading traffic from the signs (G2, G3)
- Message classes, by rules over the text (tested against real captured messages): queue
  ("QUEUE", "Queue ahead", "QUEUE / CAUTION", "Queue on slip road"), congestion ("Congestion"),
  incident ("Report of debris", "VEHICLE FIRE", "Stranded vehicle", "Incident"), closure ("CLOSED"),
  delay ("30 mins delay", "DELAYS"), journey times ("J41 30 MINS"), roadworks/tech repairs,
  safety campaigns ("SAFE TYRES / SAVE LIVES"), unknown. Unknown messages are kept and listed for review.
- Stretch state: each stretch (road, carriageway, junction A to junction B) takes the most severe class
  of the local messages on signs in or just before it. Local messages apply to the stretch ahead of the
  sign in its direction.
- Remote references (the ripple): messages naming another stretch ("M25 J16-J12 30 mins delay") are
  parsed to that stretch; the ripple joins every sign referring to it. In the 15:53 snapshot, 160 of
  1,314 lit signs named another stretch; one M25 hold-up was named on 66 signs.
- Speeds from journey-time signs: minutes to each named junction, divided into the OSM distance along
  the road, gives an average speed per stretch; compared with a free-flow baseline to show delay.

### 5.4 History and problem areas (G4)
- A small Lambda turns change events into history records, buffered and written to S3 as
  day-partitioned files (Parquet or compressed JSON lines; builder's call) with a Glue table over them.
- Queue episodes: a stretch's queue state from start to end, with its maximum extent (how many
  stretches back it reached). These are the unit for "problem areas".
- A nightly job (Lambda running Athena queries) builds the aggregates the site shows: queue-minutes per
  stretch by hour of week, longest and most frequent episodes, today against the usual. Results are
  small files in S3 served through CloudFront, so the public site never runs Athena per visitor.
- Replay: the history files for a day, filtered to sign states, let the front end play a day back.

### 5.5 Forecast (G5)
First release: a transparent heuristic. While a queue episode grows, measure how fast its upstream
edge moves (stretches per minute from the times signs lit up) and project where it reaches in the next
10-20 minutes. Shown only for growing episodes, labelled "estimate". Later, once months of history
exist: a model of how episodes on each stretch usually grow and clear (time of day, day of week),
evaluated against what actually happened, with its accuracy published on the site.

### 5.6 Travel time prediction (G7)
Approach picked: start simple, then learn (proposed 2026-12-15; Michael did not object when asking for
journeys later). Considered: rules only (cannot learn how much rain or a closure matters); a learned model
from day one (no history to train on).
1. Baseline: the current time, moving towards what is usual for that stretch, hour and weekday.
2. Once enough history exists: a trained model adding queue state, neighbouring stretches, closures,
   speed limits, weather and calendar. Tested on later days than it was trained on.
3. Every prediction is stored and scored when its time comes. The model replaces the baseline only where
   it beats it; a source stays in the model only if it measurably helps.
Horizons: 15, 30, 60 and 120 minutes. Every prediction has a range as well as a number.

### 5.7 Ready for full journeys (G9)
- Roads are stored from stage 1 as a directed network: junction-to-junction stretches with length, plus
  the links between motorways at interchanges. Each stretch has a stable id used by every source.
- Predictions answer "how long will this stretch take if entered at time T", so a journey is a chain:
  each stretch uses the time you reach it, not the time you set off.
- First journeys: motorway junction to motorway junction. Address to address needs local roads, a routing
  engine and times for roads we have no data on; decided when we get there.
- Where a stretch has no prediction, the journey says so and shows the typical time instead.

### 5.8 Website
- Static single-page app on S3 + CloudFront. Reads `live/latest.json` and polls it about every 30 s;
  history views read precomputed files or call a small HTTP API (API Gateway + Lambda) for the few
  questions that need parameters (one sign's diary, one stretch's history, one day's replay).
- Map: a WebGL map library (MapLibre GL JS or similar, open source) over a self-hosted basemap
  (e.g. Protomaps PMTiles on S3). No paid tile service.
- Sign drawing: the spike's renderer (public-domain X11 6x10 bitmap font, housing, unlit dots,
  boards on posts with overlap avoidance, gantry close-up) is the reference; rebuild it properly.
- Shareable views via the URL hash (a sign, a stretch, a hold-up, a past moment).
- Attribution: "Powered by National Highways' Transport Data Feeds" and "© OpenStreetMap contributors"
  on every page.

## 6. Design direction (decided in the spike)

"The road atlas": a printed road-atlas page, motorways in atlas blue with white casing, junction
numbers in black boxes, lit signs as amber LED boards on posts, red for the ripple. Palette and type in
the design log entry of 2026-12-14 (paper #F3F0E6, motorway blue #1F4E9C, A-road green #2E7D4F,
ink #1B1E24, sign face #111111, LED amber #FFB21E, alert red #C8102E; Overpass for the interface). A
night version is the same idea in dark. Reference: `spikes/signs-map/` and the private prototype
https://claude.ai/artifact/13Xv7XmrCTcoGcxYLFLLyv. Before building the front end, the
distinctive-frontend-design skill's plan step runs again for the full site (history views, sign diary,
landing state) and DESIGN.md is written.

## 7. Run like a company

- Infrastructure: AWS CDK (TypeScript), one app with separate stacks for data, pipeline, API and site.
  Two environments, staging and production, in the same project, fully separate resources and names.
  Staging has no collector polling NH (one key, 10 calls a minute, production uses 5): it replays
  production's raw snapshots from S3 (read-only access to the production raw bucket) through its own
  pipeline. Claude's call, from the builder check: keeps the rate limit for production, retries and the
  nightly contract test.
- CI/CD: GitHub Actions with OIDC. On every pull request: lint, type check, unit tests, CDK synth and
  diff, front-end build. On merge to main: deploy to staging, run smoke tests against staging, then
  production after a manual approval.
- Testing: unit tests for parsing, diffing, message classes, stretch state, ripple and speed maths,
  using real captured snapshots as fixtures (the 2026-12-14 captures are the first); CDK assertion
  tests for security-relevant settings; a nightly contract test against the live API that alerts when
  NH changes the shape; end-to-end smoke tests on the deployed site (map loads, latest file is fresh).
- Security: least-privilege IAM per function; the NH key in SSM Parameter Store SecureString (free
  tier) read at run time; no secrets in the repo or CI logs; S3 buckets private behind CloudFront
  origin access control; HTTPS only; API throttling.
- Monitoring: CloudWatch alarms on collector failures, feed staleness (no new data for 15 minutes in
  daytime), queue dead letters, API errors, and the budget; alerts by email through SNS. A public
  status line on the site ("last update from National Highways: 2 minutes ago").
- Backups and recovery: S3 versioning and lifecycle rules on the raw and history buckets; DynamoDB
  point-in-time recovery on `SignState`; a written RUNBOOK with a restore test actually performed
  (rebuild state and history from raw snapshots).
- Cost: tags on everything, AWS Budgets alarm, log retention 14 days, lifecycle raw snapshots to a
  cheaper storage class after 30 days. Estimated raw storage: one snapshot per change batch, about
  0.23 MB compressed (measured 2026-12-15); up to about 34 GB a year at 400 changed snapshots a day.
- Docs: README (status, next step), DESIGN.md (look), RUNBOOK (operations, incidents, restore),
  ADRs for each real decision (why serverless, why S3 + Athena, why not paid traffic data).

## 8. Left to the builder

Language details (TypeScript throughout is Claude's call: CDK, Lambdas on Node, front end), the
queue technology (SQS or EventBridge), history file format, map library, basemap build, exact
message-class rules (driven by real data), the free-flow baseline method, test framework, page layout
of the history views, naming.

## 9. Stages and what comes later

1. Foundations: repo on GitHub, CDK app, budgets and alarms, CI/CD, collector storing raw snapshots and
   current state, monitoring. History starts accumulating from day one, before anything is public.
   Stage 1 also collects every other permitted source (closures, speed limits, weather, warnings,
   floods, TfL, calendar): missed days cannot be recovered.
2. Live map (G1) on the public site with attribution and status line.
3. Traffic from signs and the ripple (G2, G3), speeds from journey-time signs, current issues (G8).
4. History and problem areas, replay (G4). Publishing it is allowed by the licence as read on 2026-12-19 (clause 21(e) is gone).
5. Forecast (G5) and stretch travel times (G7): baseline first, trained model when history allows.
6. Full journeys (G9): motorway junction to junction first.
Later: accounts and "watch my commute" alerts (auth), a public API with keys,
NTIS live speeds if access is granted, a sign-picture share button.

Before stage 1 starts collecting, Michael emails NH (Digital Lab) about storing history, training
predictions on it (clause 21(e) bars "data mining" without a written licence) and current NTIS access.
Moved forward from stage 4 on 2026-12-15, because prediction depends on the answer. Claude drafts the email.
(Since 2026-12-19: the clause is gone from the licence, see https://developer.data.nationalhighways.co.uk/terms.)
