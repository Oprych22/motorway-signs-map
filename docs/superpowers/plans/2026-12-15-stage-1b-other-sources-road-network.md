# Stage 1b: Other Sources and Road Network Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Collect every other permitted source (closures, weather, warnings, floods, London roads, bank holidays) with the same care as the signs, and build the motorway network that all of them will be placed on.

**Architecture:** One small Lambda per source, all from one handler: fetch, keep the raw answer in S3, turn it into common "road event" records in a new DynamoDB table, then mark the source fresh. One checker Lambda per environment fails when any source is overdue, which is the only new alarm. Separately, a build script turns an OpenStreetMap extract into junction-to-junction stretches, checked against the places the signs name.

**Tech Stack:** As stage 1a, plus `fast-xml-parser` (Met Office RSS) and, for the extract only, Python with `osmium`.

**Spec:** `docs/superpowers/specs/2026-12-14-motorway-signs-design.md` (sections 3, 5.1 last paragraph, 5.2, 5.7, 9)

## Global Constraints

- All of stage 1a's: eu-north-1 only, under about GBP 10 a month, logs 14 days, both tags on everything, hyphens in names, least-privilege roles, no NAT, VPC or RDS. Load the `aws-cdk` skill before Tasks 4 and 5.
- **Production collects nothing new until Michael names the sources to switch on.** `production.sources` ships as `[]`.
- NH closures follow `scheduleEnabled`, like the signs. Staging never calls National Highways.
- The NH limit of 10 calls a minute is per key and shared: signs use 5 (7 with retries).
- The NH key is only in `.env` and SSM. Never in code, logs, fixtures, CI or chat.
- A push to `master` deploys staging. Work on branches `stage-1b-sources` (Tasks 1 to 5) and `stage-1b-network` (Tasks 6 and 7); the two parts do not depend on each other.

## Facts checked 2026-12-15

| Source | Request | Found |
|---|---|---|
| Open-Meteo | `https://api.open-meteo.com/v1/forecast`, comma-separated `latitude` and `longitude`, `models=ukmo_seamless` | Works. A JSON array, one entry per point. Header `X-RateLimit-Cost: 2.0` for two points, so **each point counts as a call**: 100 points is 100. Limits: 600 a minute, 5,000 an hour, 10,000 a day, counted by IP address. |
| Met Office warnings | `https://www.metoffice.gov.uk/public/data/PWSCache/WarningsRSS/Region/UK` | Works. RSS 2.0. No warnings in force, so **the shape of an item has not been seen**. |
| Floods | `https://environment.data.gov.uk/flood-monitoring/id/floods` | Works, OGL v3. 2 items: `floodAreaID`, `description`, `severity`, `severityLevel`, `timeRaised`, `timeMessageChanged`. Times carry no zone. |
| TfL | `https://api.tfl.gov.uk/Road/all/Disruption` | Works without a key. 101 items with `id`, `category`, `location`, `point` (a string, `"[lon,lat]"`), `startDateTime`, `endDateTime`, `status`. **Terms not read**: the terms page gave only its title. |
| Bank holidays | `https://www.gov.uk/bank-holidays.json` | Works. `england-and-wales.events[]` with `title` and `date`, to the end of 2029. |
| NH closures | `https://api.data.nationalhighways.co.uk/roads/v2.0/closures?closureType=planned` (or `unplanned`) | From saved captures: 425 situations (363 ids) and 827 records in 3 files; 675 planned, 98 active, 54 suspended. Every record has a `posList` line (latitude first), a place and an end time. Not recorded: whether the next page comes in `x-next`, as it does for signs. |
| NH Speed Managed Areas | unknown | Endpoint not found. Out of scope until it is. |

- Closure captures: `~/.cache/signs-snapshots/2026-12-15T1455/planned0.json`, `planned1.json`, `unplanned0.json`.
- Open-Meteo's free tier is for non-commercial use. Its terms allow "private or non-profit websites or apps that do not have subscriptions or advertising", and do not say whether a Bromputers credit counts as promotion.
- Road trial on the cached `~/.cache/signs-osm/england.osm.pbf`: 9,439 motorway ways and 1,409 junction nodes with a number, read in under 6 minutes. A plain trace from junction to junction found **525 of the 635** stretches that signs name as "between Jx and Jy" (2,292 of 2,629 signs). For 75 of the 110 missing, the opposite direction exists: the junction number is tagged on one carriageway only. The trace also made one false stretch, M5 J8 to J1, where J1 is the M50's.
- Another 143 motorway signs (76 places) use other ends, such as "M6 southbound between M6 Toll and J3".

## Decisions

- **Raw answers are always saved**, even when unchanged. They are small (the biggest, planned closures, is 6.9 MB an hour before compression), and forecasts must be kept as issued.
- **A new table, `motorway-signs-<env>-sources`.** The signs table cannot be shared: `readAll` takes every item except `META` for a sign.
- **Staging closures replay from `seed-closures/`**, not `seed/closures/`: the signs replay plays every file under `seed/`.
- **One checker instead of an alarm per source**: cheaper, its log names the late source, and the site's status line can later read the same records.
- **Weather points come from sign positions**, so weather does not wait for the network.
- The network is a file in the repository. The spec says S3; it goes there with its first reader (stage 3), as 1a did with `live/latest.json`.

| Source name | Schedule | Overdue after | Fewest events accepted |
|---|---|---|---|
| `closures-unplanned` | odd minutes, `cron(1/2 * * * ? *)` | 15 min | 0 |
| `closures-planned` | minute 30 of each hour | 150 min | 50 |
| `weather` | production every 30 min, staging every 3 hours | 100 min, staging 400 min | none (raw only) |
| `warnings` | every 10 min | 45 min | 0 |
| `floods` | every 15 min | 60 min | 0 |
| `tfl` | every 5 min | 30 min | 1 |
| `holidays` | daily at 04:00 UTC | 50 hours | 8 |

NH calls in the worst minute: signs 5 + planned 3 = 8, or signs 5 + unplanned 1 = 6. The closures contract test runs at 03:10 (signs 5 + 3 = 8), away from the signs contract test at 03:00.

## Review Focus

1. A source answers 200 with an error page or an empty list: the raw answer is kept, current events stay, the source is not marked fresh. Task 1.
2. One source is down for hours: the others keep running, and the alarm's log names the late one. Tasks 1 and 4.
3. Times without a zone (floods): read as UK time, so a summer flood is not an hour out. Task 2.
4. The first real weather warning arrives in a shape nobody has seen: the raw answer is kept and a missing field does not lose the warning. Task 2.
5. Two motorways share a carriageway or a junction number (M5/M50, M60/M62): no stretch may join junctions of different roads. Task 7.

## Out of scope, on purpose

Speed Managed Areas, school holidays and events (no source yet); NTIS and TomTom; matching events to stretches (stage 3, its first reader); A-road stretches (spec non-goal); switching production signs on.

## File map

| File | Responsibility |
|---|---|
| `src/events/types.ts` | `RoadEvent`, `SourceName`, `SourceDefinition` |
| `src/events/collect.ts` | One run of one source, no AWS types |
| `src/events/parse/*.ts` | One parser per source: `closures`, `warnings`, `floods`, `tfl`, `holidays` |
| `src/events/registry.ts` | The table above as code |
| `src/sources/http.ts`, `src/sources/nh.ts` | Plain fetch with retries; NH paging for any NH product |
| `src/sources/weather.ts`, `weather-points.json` | Weather request and its points |
| `src/store/events.ts` | DynamoDB access for events and freshness |
| `src/handlers/source.ts`, `source-check.ts` | Lambda entry points |
| `infra/sources-stack.ts` | Table, Lambdas, schedules, alarm |
| `tools/roads/extract.py` | OpenStreetMap extract to motorway ways and junctions |
| `src/network/*.ts`, `scripts/build-network.ts` | Stretches and links, and their check against signs |
| `data/network.json.gz`, `data/network-gaps.md` | The built network, and what it does not cover |

---

## Part A: other sources

### Task 1: Common event record and one source run

**Files:** Create `src/events/types.ts`, `src/events/collect.ts`, `src/store/events.ts`, `test/events/collect.test.ts`, `test/store/events.test.ts`. Modify `src/store/raw.ts` (export a save that takes a prefix).

**Interfaces, consumes:** `SnapshotSource`, `rawKey`, `packCapture`. **Produces:**
```ts
type SourceName = 'closures-unplanned' | 'closures-planned' | 'weather' | 'warnings' | 'floods' | 'tfl' | 'holidays';
interface RoadEvent { source: SourceName; id: string;
  kind: 'closure' | 'weatherWarning' | 'flood' | 'disruption' | 'holiday';
  title: string; place: string; status: string | null;
  start: string | null; end: string | null;          // ISO UTC; a date only for holidays
  line: [lat: number, lon: number][] }               // empty when the source gives no position
interface SourceDefinition { name: SourceName; minEvents: number;
  parse: ((pages: unknown[]) => RoadEvent[]) | null }   // null: raw only
interface Freshness { source: SourceName; okAt: string; eventCount: number }
interface EventStore {
  readEvents(source: SourceName): Promise<Map<string, RoadEvent>>;
  apply(source: SourceName, c: { put: RoadEvent[]; removed: string[]; seenAt: string }): Promise<void>;
  writeFreshness(f: Freshness): Promise<void>;
  readFreshness(source: SourceName): Promise<Freshness | null> }
function saveRaw(s3: S3Client, bucket: string, prefix: string, at: Date, pages: unknown[]): Promise<string>
function dynamoEventStore(db: DynamoDBDocumentClient, table: string): EventStore
function collectSource(d: { definition: SourceDefinition; source: SnapshotSource;
  saveRaw: (at: Date, pages: unknown[]) => Promise<string>; events: EventStore; now: () => Date }):
  Promise<{ source: SourceName; events: number; changed: number }>
```

- [x] **Step 1: Write the failing `collectSource` tests** with in-memory stores:
  - `keeps raw, then events, then freshness`: the calls happen in that order.
  - `writes only what changed`: of three events, one edited, one new and one gone gives `put` of 2, `removed` of 1, `changed` 3. An identical second run puts nothing and still writes freshness.
  - `parse failure keeps the raw answer`: rejects, `saveRaw` called once, events and freshness untouched.
  - `too few events`: `minEvents` 1 and an empty list rejects with `/too few events/`; events and freshness untouched.
  - `raw only`: `parse: null` writes raw and freshness with `eventCount` 0, never reads events.
  - `repeated id`: two events with the same id are stored once, the later in the list winning.
- [x] **Step 2: Write the failing store tests** with `aws-sdk-client-mock`: key is `pk` = source name and `sk` = `EVENT#<id>` or `FRESH`; `readEvents` queries one `pk` with `begins_with(sk, 'EVENT#')` and follows pagination; `apply` keeps `firstSeenAt` from the first time an id was stored and sets `changedAt` to `seenAt`; batches of 25 with `UnprocessedItems` retried as in `src/store/state.ts` (move that loop to `src/store/batch.ts` and use it from both).
- [x] **Step 3:** Run `npx vitest run test/events test/store`. Expected: FAIL, module not found.
- [x] **Step 4:** Implement. Compare events by their JSON with sorted keys.
- [x] **Step 5:** Run `npm run check`. Expected: PASS, stage 1a tests included.
- [x] **Step 6:** Commit `feat: common road events and one source run`.

### Task 2: The public sources

**Files:** Create `src/sources/http.ts`, `src/events/parse/floods.ts`, `tfl.ts`, `holidays.ts`, `warnings.ts`, matching tests under `test/events/parse/` and `test/sources/http.test.ts`, and fixtures `test/fixtures/floods.json`, `tfl.json`, `holidays.json`, `warnings-none.xml`, `warnings-made-up.xml`. Modify `package.json`.

**Interfaces, produces:**
```ts
function httpSource(o: { url: string; as: 'json' | 'text'; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> }): SnapshotSource
function ukTimeToUtc(local: string): string     // '2026-07-01T16:06:00' -> '2026-07-01T15:06:00.000Z'
const parseFloods, parseTfl, parseHolidays, parseWarnings: (pages: unknown[]) => RoadEvent[]
```

- [x] **Step 1:** Save today's real answers as fixtures with `curl`, trimming TfL to 5 items. `warnings-made-up.xml` is the real empty feed plus one hand-written `<item>` with a comment saying it is invented.
- [x] **Step 2: Write the failing tests:**
  - `httpSource`: one page; 10 s timeout; retries network errors, 429 and 5xx after 1 s then 3 s; 404 is not retried; sends a generic `User-Agent` of `motorway-signs-collector` and no contact details.
  - Floods: `031WAF114` gives `kind` `flood`, `title` `Flood alert`, `place` `Severn Vyrnwy confluence`, `start` `2026-12-15T16:06:22.000Z`, `end` null. `ukTimeToUtc` is right in July and December.
  - TfL: `TIMS-239719` gives `title` `Surface damage: Pothole`, `line` `[[51.576153, 0.044275]]`, `start` `2026-12-15T13:36:18Z`. An item with no `point` keeps an empty `line`.
  - Holidays: England and Wales only; `2026-12-25` gives `id` `2026-12-25`, `start` and `end` `2026-12-25`.
  - Warnings: the empty feed gives `[]`; the invented item gives its title; an item with only a title is kept, its `id` a hash of the title; a page that is not RSS throws `ShapeError`. `start` and `end` are null until a real item has been seen.
  - Every parser throws `ShapeError` on `[{ error: 'x' }]`.
- [x] **Step 3:** Run `npx vitest run test/events/parse test/sources/http.test.ts`. Expected: FAIL.
- [x] **Step 4:** Implement. `fast-xml-parser` for RSS, with entity processing off.
- [x] **Step 5:** Run `npm run check`. Expected: PASS. Commit `feat: floods, TfL, bank holiday and weather warning sources`.

### Task 3: National Highways closures and weather

**Files:** Create `src/events/parse/closures.ts`, `src/sources/weather.ts`, `src/sources/weather-points.json`, `scripts/pick-weather-points.ts`, tests for each, and `test/fixtures/closures-2026-12-15.json.gz` (the three captures as `{ planned: [2 pages], unplanned: [1 page] }`). Modify `src/sources/nh.ts`, `test/sources/nh.test.ts`.

**Interfaces, produces:**
```ts
function nhPages(o: { start: string; maxPages: number; retries: number; getKey; fetch?; sleep? }): SnapshotSource
function nhSource(o): SnapshotSource             // unchanged for callers: signs, 8 pages, 2 retries
const parseClosures: (source: 'closures-planned' | 'closures-unplanned') => (pages: unknown[]) => RoadEvent[]
function weatherSource(o?: { fetch?; sleep? }): SnapshotSource
function pickPoints(signs: Sign[], spacingKm: number): [lat: number, lon: number][]
```

- [x] **Step 1: Write the failing tests:**
  - All existing `nhSource` tests still pass unchanged. `nhPages` with `retries: 0` makes one call on a 503, then rejects.
  - Closures: the unplanned capture's `signs/M11-S6230J` gives `status` `active`, `place` `M11 northbound within J6 before M25 J27 anti-clockwise access`, `start` `2026-12-15T14:42:23.23Z`, `end` `2026-12-15T14:57:23.23Z`, and a first point of `[51.674544, 0.120628]`. Event `id` is `<situation idG>/<record idG>`. Both location shapes are read (`locLocationGroupByList` in 636 records, `locSingleRoadLinearLocation` beside `locLinearLocation` in 191). Every event in the fixture has a place, an end and at least 2 points. Of a repeated id, the later `situationRecordVersionTime` wins.
  - Weather: one request with all points, `hourly=temperature_2m,precipitation,snowfall,visibility,wind_gusts_10m`, `models=ukmo_seamless`, `forecast_hours=48`, `timezone=UTC`. It rejects if the answer has a different number of entries than points.
  - `pickPoints`: deterministic; no two points closer than `spacingKm`; every sign within `spacingKm` of a point.
- [x] **Step 2:** Run the new tests. Expected: FAIL.
- [x] **Step 3:** Implement. Closures: 4 pages at most and 0 retries, which keeps the call budget above. Run the script over the signs fixture with the spacing that gives 80 to 120 points, and commit the result.
- [x] **Step 4:** Run `npm run check`. Expected: PASS. Commit `feat: closures and weather sources`.

### Task 4: Handlers, checker and sources stack

**Files:** Create `src/events/registry.ts`, `src/handlers/source.ts`, `src/handlers/source-check.ts`, `infra/sources-stack.ts`, `infra/lambda.ts` (the `lambda` helper moved out of `pipeline-stack.ts`), and tests for each. Modify `infra/config.ts`, `infra/app.ts`, `infra/pipeline-stack.ts`, `src/handlers/contract.ts`, `test/infra/config.test.ts`.

**Interfaces, produces:**
```ts
interface EnvConfig { /* as now, plus */ sources: SourceName[] }
// staging: all seven. production: []
function overdue(now: Date, wanted: SourceName[], fresh: Map<SourceName, Freshness>, env: 'staging' | 'production'): SourceName[]
function checkClosures(planned: SnapshotSource, unplanned: SnapshotSource): Promise<{ planned: number; unplanned: number }>
```
Names: stack `motorway-signs-<env>-sources`, functions `motorway-signs-<env>-source-<name>` and `motorway-signs-<env>-source-check`, alarm `motorway-signs-<env>-sources-late`.

- [x] **Step 1: Write the failing tests:**
  - `overdue`: names exactly the sources past the limits in the Decisions table; one that has never run counts as overdue; a source not in `wanted` is ignored.
  - Checker handler: throws an error naming every overdue source; returns quietly when there are none.
  - Stack: with `sources: []` there are no source Lambdas, no checker, no schedules and no alarm, but the table exists. In production, NH closures need both `sources` to name them and `scheduleEnabled`.
  - Schedules match the Decisions table; retries 0. Only the closures Lambdas in production may read the key parameter. Each source Lambda may write only `raw/<name>/*` and only the sources table; staging closures may also read `seed-closures/*`. No `*` resource.
  - Table: on-demand, point-in-time recovery, retained. Both tags everywhere.
  - Alarm: the checker runs every 15 minutes; its `Errors` metric at 1 or more in 2 of 2 periods of 15 minutes; missing data is `BREACHING`, so a dead checker is noticed too.
  - `checkClosures` passes on the fixture and fails under 50 planned. The closures contract test runs daily at 03:10 Europe/London in production and uses the existing `contract-errors` alarm.
- [x] **Step 2:** Run them. Expected: FAIL.
- [x] **Step 3:** Implement. The alarm sends to the existing SNS topic, passed as a prop, so nobody has to confirm another email.
- [x] **Step 4:** Run `npm run check && ALERT_EMAIL=test@example.com npm run synth`. Expected: PASS, with `motorway-signs-staging-sources` and `motorway-signs-production-sources` listed. Run `npx cdk diff motorway-signs-staging-pipeline`: moving the helper must replace nothing.
- [x] **Step 5:** Commit `feat: source schedules and one late-source alarm`.

### Task 5: Deploy, prove and document

**Files:** Modify `infra/github-stack.ts` and its test, `scripts/smoke.sh`, `test/scripts/smoke.test.ts`, both workflows, `RUNBOOK.md`, `README.md`, `~/code/SERVICES.md`.

- [x] **Step 1:** Write the failing tests, then implement: deploy roles may also invoke `motorway-signs-<env>-source-*` and describe the sources stack; `smoke.sh staging` invokes every source once, then the checker, and fails on any function error; `smoke.sh production` still starts nothing. Both workflows deploy the sources stack too.
- [x] **Step 2:** Upload the closure captures to staging `seed-closures/planned/` and `seed-closures/unplanned/`, packed as `Capture` files.
- [x] **Step 3:** Run `/code-review` on the branch and fix what it finds.
- [x] **Step 4: ASK MICHAEL**, showing `cdk diff`, then deploy `motorway-signs-github` from the laptop and merge to `master`. Expected: CI green, all seven sources run in the smoke test.
- [x] **Step 5: Drill.** Disable the staging floods schedule. Expected: the `sources-late` email within 100 minutes and `floods` named in the log. Switch it back and see it clear. Record both times in `RUNBOOK.md`.
- [x] **Step 6:** Run the production workflow (`sources: []`), then invoke the closures contract test once. Expected: at least 50 planned. This is also what proves closures page through `x-next`; if not, fix `nhPages` first.
- [x] **Step 7:** Document the sources, the alarm and how to switch one on in `RUNBOOK.md`; update the README. Commit `docs: other sources`.
- [x] **Step 8:** For each source Michael has approved, add it to `production.sources`, change the config test, push, and run the production workflow.

## Part B: road network

### Task 6: OpenStreetMap extract

**Files:** Create `tools/roads/extract.py`, `tools/roads/requirements.txt`, `tools/roads/README.md`, `test/fixtures/osm-m6-m5.json.gz`.

**Produces:** `extract.py <in.osm.pbf> <out.json>` writing
`{ "osmDate": string, "ways": [{ "id", "kind": "motorway"|"link", "refs": string[], "oneway": boolean, "nodes": number[] }], "nodes": { "<id>": [lat, lon] }, "junctions": { "<node id>": "<ref>" } }`.

- [x] **Step 1:** Write it from the spike's `osm_extract.py`. Take `motorway` and `motorway_link`, plus `trunk` ways whose `ref` contains `(M)`. Motorways are one-way unless tagged `oneway=no`. Split `ref` on `;`.
- [x] **Step 2:** Run it on `~/.cache/signs-osm/england.osm.pbf`. Expected, for that file: 9,439 motorway ways, 5,625 links, 10 trunk and 1,409 numbered junctions.
- [x] **Step 3:** Cut the fixture: every way with ref M5, M6 or M50 and the links touching them. Commit `feat: motorway extract from OpenStreetMap`.

### Task 7: Stretches, links and the check against signs

**Files:** Create `src/network/types.ts`, `trace.ts`, `place.ts`, `check.ts`, `scripts/build-network.ts`, `data/network.json.gz`, `data/network-gaps.md`, and tests under `test/network/`.

**Interfaces, consumes:** the extract, `Sign`. **Produces:**
```ts
interface Stretch { id: string;               // 'M6/northbound/J41-J42'
  road: string; direction: string; from: string; to: string;   // 'J41', or a road name at a motorway's end
  km: number; line: [lat: number, lon: number][]; next: string[] }   // ids reachable from its end
interface Network { osmDate: string; stretches: Stretch[] }
function parsePlace(place: string): { road: string; direction: string; from: string; to: string } | null
function buildNetwork(extract: Extract, signs: Sign[]): Network
function checkNetwork(n: Network, signs: Sign[]): { named: number; covered: number; gaps: string[]; suspicious: string[] }
```
How it works, where the tests leave a choice:
1. For each road, follow its one-way motorway ways from each numbered junction node to the next different number.
2. Where a number is tagged on one carriageway only, use the nearest point of the other carriageway of the same road, within 1.5 km, as that junction. This is aimed at the 75 one-sided gaps.
3. A junction belongs to a road only if its node lies on a way of that road, and a stretch is kept only if signs name it or its reverse, or its junctions are neighbours in the road's order. This removes M5 J8 to J1.
4. Direction words come from the signs on the same carriageway, or from the compass bearing where there are none.
5. `next` holds the following stretch on the same road, and any stretch of another motorway reached over links only.

- [x] **Step 1: Write the failing tests:**
  - `parsePlace`: `M5 northbound between J19 and J18`; `M25 anti-clockwise between J22 and J21A`; `M1 southbound between J29a and J29` gives `J29A`; `M6 southbound between M6 Toll and J3` gives `from` `M6 Toll`; `M62 eastbound at the Birch services between J18 and J19` gives J18 and J19; `M62 eastbound between J8 and J9 after services` gives J8 and J9; an A road gives null.
  - On the fixture: `M6/northbound/J41-J42` is 20.0 km and `M5/southbound/J19-J20` is 10.4 km, each within 0.3; no stretch is M5 J8 to J1; `M6/northbound/J29-J30`, missing in the trial, exists.
  - Ids are unique and come out the same when the extract's ways are shuffled.
  - The end of every `next` link lies within 3 km of the start of the stretch it names.
  - `checkNetwork` marks as suspicious a stretch over 35 km, or one that differs from its reverse by more than 25% and 2 km.
- [x] **Step 2:** Run `npx vitest run test/network`. Expected: FAIL.
- [x] **Step 3:** Implement, then run `npx tsx scripts/build-network.ts --extract <out.json>` for the whole country.
- [x] **Step 4: Check the result.** At least 600 of the 635 stretches named as "between Jx and Jy" are covered (the trial had 525). Each one not covered, and each suspicious one, is listed in `data/network-gaps.md` with its reason. Look at M25, M60, M42 and the M5/M6 interchange on a map. If under 600, report the pattern in the gaps; do not lower the number.
- [x] **Step 5:** Add a test that the committed network passes `checkNetwork` with at least 600 covered, so a later rebuild cannot quietly get worse. Run `npm run check`. Expected: PASS.
- [x] **Step 6:** Run `/code-review`, fix, merge. Note the OpenStreetMap licence (ODbL, attribution) and how to rebuild in `tools/roads/README.md`. Update the README. Commit `feat: motorway network from junction to junction`.

## Waiting on Michael

1. ANSWERED 2026-12-15: floods and bank holidays may start in production once this is deployed (Task 5 step 8). No other source yet.
2. Weather: ask Open-Meteo (info@open-meteo.com) whether a free site with a Bromputers credit is non-commercial. Until then it runs in staging only, where raw copies expire after 14 days.
3. TfL and Met Office warnings: their terms on storing and republishing have to be read first, TfL's in a browser.

## Done when

- All seven sources run in staging, and have for 24 hours with no unexplained alarm; the late-source alarm has been seen to fire and clear.
- Production is deployed with exactly the sources Michael approved.
- The network covers at least 600 of the 635 named stretches, and every gap is written down.
