# Stage 3b: current issues from the other sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Place National Highways closures, Open-Meteo weather and Environment Agency floods on the network's stretches,
with what is in force now and what comes in the next 12 hours, in a separate issues reader behind a queue that writes
`live/issues.json`; draw it on the staging map (look A), in the stretch card and in a "Now on the motorways" list.

**Architecture:** Pure functions in `src/issues/` turn the stored events (`sources` table), the newest weather raw answer
and cached flood outlines into an `IssuesFile`. A DynamoDB stream on the sources table (event items only, through an
EventBridge Pipe) and an EventBridge Scheduler every 15 minutes both put messages on one SQS queue (dead-letter queue after
3 tries); the reader Lambda reads the current store, never the message. Staging's closure replay moves the 2026-12-15
capture onto today. The page polls `issues.json` beside `latest.json` and `traffic.json`.

**Tech Stack:** TypeScript, Vitest, AWS CDK (DynamoDB Streams, EventBridge Pipes and Scheduler, SQS, Lambda Node 24 arm64,
CloudWatch), MapLibre GL, Vite, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-17-stage-3b-current-issues-design.md` (read it first; it wins over this plan on
what, this plan decides how). Also read the 3a spec and plan beside it: this stage copies their patterns.

## Global Constraints

- AWS eu-north-1 only; no Lambda@Edge; whole project under about GBP 10 a month, this stage under 0.50 USD a month; tags
  and 14-day logs as everywhere (`infra/lambda.ts`, `tagStack`).
- Everything new in AWS exists only for an environment with a site (`config.site`); production has none, so gets none.
- Production collects only floods and bank holidays. Do not add sources to `production` in `infra/config.ts`. The National
  Highways key never appears in code, logs, commits or chat.
- Look A (Michael, 2026-12-17): a mainline carriageway closure in force uses the existing red hatched band (`closed`),
  worst wins (closed, then queue, then slow). Weather and flood symbols are ink on paper; water is the only new colour
  (hatch `#5B8DBE` on `#DCE8F2`, outline `#3E6F9E`, symbol `#2C557C`; contrast measured, day and night, in DESIGN.md).
  Nothing is drawn for fine weather or for roadworks.
- Now on the map; "Coming up" (starts within the next 12 hours) in the card only. `COMING_UP_MS = 12 * 3_600_000`.
- Bad weather (fixed): gusts >= 50 mph; visibility < 200 m; snowfall > 0; precipitation >= 4 mm an hour; temperature
  <= 0 °C with precipitation > 0. Symbol priority: snow, ice, fog, gusts, rain. Open-Meteo gusts are km/h: mph = km/h x 0.621371.
- Floods: shown for "Flood alert", "Flood warning", "Severe flood warning" (case-insensitive); not "Warning no longer in
  force". Warnings and severe warnings: area drawn, symbol on stretches within 500 m. Alerts: no area, symbol only on
  stretches that pass through the outline.
- Every issue names its source: "National Highways closures", "Open-Meteo", "Environment Agency". Times in UK time, with
  the weekday when not today ("Closed Fri 21:00 to Sat 06:00").
- Copy (sentence case): "Now on the motorways"; "Closed: N stretches"; "Floods: N stretches"; "Strong gusts: N stretches"
  (and "Snow:", "Ice risk:", "Fog:", "Heavy rain:"); "Also here now"; "Coming up, next 12 hours"; "Due now, not yet
  confirmed"; "late, last read HH:MM"; "replayed from 15 December"; weather lines say "forecast".
- Staging closures are a replay and say so; production never replays.
- Slip roads are not places; narrow lanes, lane closures, `other` and slip-road closures are card only (kind `roadworks`).

## Review Focus

1. A closure description with no direction, or both directions ("M1 J10 northbound and southbound"), must not paint the
   wrong carriageway: one direction named, that carriageway; both named, both; none, unplaced (never both by guess).
   Test in Task 4.
2. Staging's replay at 02:00 must show last night's closures as active, not tonight's as coming up: the capture's moment
   moves to the latest same time of day at or before now. Test in Task 2.
3. Open-Meteo hourly arrays can hold `null`: a null is "no reading", never 0 °C or 0 m visibility (which would be ice or
   fog). Test in Task 3.
4. An EA outline that fails to fetch, or is a large MultiPolygon: the run still succeeds, the flood is listed in cards and
   the list as "area not drawn", and the failure is retried on a later run, not on every run in a burst. Test in Task 5.
5. `issues.json` missing, malformed or older than 20 minutes: the page keeps the last good one (or none), the signs' bands
   still draw, and nothing from it is shown as current. Test in Task 10.

---

### Task 1: Closures keep their type; floods keep their level

**Files:**
- Modify: `src/events/types.ts`, `src/events/parse/closures.ts`, `src/events/parse/floods.ts`
- Test: `test/events/parse/closures.test.ts`, `test/events/parse/floods.test.ts` (extend the existing ones)

**Interfaces:**
- Produces (in `RoadEvent`, optional so other sources are unchanged):
  ```ts
  /** Closures: National Highways' roadOrCarriagewayOrLaneManagementType value, e.g. 'carriagewayClosures'. */
  management?: string | null;
  /** Floods: the EA severity level, 1 severe to 4 no longer in force. */
  level?: number | null;
  ```

- [ ] **Step 0: Read the evening capture** (`test/fixtures/closures-2026-12-17-evening.json.gz`, taken 21:05 UTC by hand
  with Michael's yes; if it is missing, ask him before taking one). Count carriageway closures by status. If overnight ones
  inside their window show `active`, the in-force rule is `'active'`; if they stay `planned`, it is `'planned-in-window'`.
  Write the finding and counts into the spec, section 8a, and use it as `IN_FORCE_RULE` in Task 6.
- [ ] **Step 1: Write the failing tests:** on the 2026-12-15 capture, 292 events have `management === 'carriagewayClosures'`,
  534 `'other'`, 1 `'laneClosures'`; a record without the field gives `null`. Floods fixture: levels `[3, 4]`.
- [ ] **Step 2:** Run `npx vitest run test/events/parse` → FAIL.
- [ ] **Step 3:** Implement: read `roadOrCarriagewayOrLaneManagementType.value` and `severityLevel` (a number, else null).
- [ ] **Step 4:** Run → PASS; `npm run check` → PASS. Note in the commit that every stored closure and flood is rewritten once
  on the next run (the event's content changed); that is expected.
- [ ] **Step 5:** Commit `feat(events): closures keep their type, floods their level`.

### Task 2: Staging's closure replay moves onto today

**Files:**
- Create: `src/sources/shift-closures.ts`
- Modify: `src/sources/replay.ts` (optional `transform(pages, fetchedAt, now)`), `src/handlers/source.ts` (closures replay
  passes `shiftClosures`)
- Test: `test/sources/shift-closures.test.ts`, `test/sources/replay.test.ts`

**Interfaces:**
- Consumes: `Capture` (`fetchedAt`, `pages`) from `src/store/capture.ts`.
- Produces:
  ```ts
  /** Whole days to add so the capture's moment lands on the latest same time of day at or before `now`. */
  export function shiftDays(capturedAt: Date, now: Date): number;
  /**
   * Returns new pages (input untouched): every overallStartTime/overallEndTime moved by shiftDays; status set from the
   * moved times against `now` (inside the window 'active', before it 'planned'), except 'suspended' stays; records whose
   * moved end is before `now` are removed, and a situation left with no records is removed.
   */
  export function shiftClosures(pages: unknown[], capturedAt: Date, now: Date): unknown[];
  ```
  `replaySource` gains `transform?: (pages: unknown[], fetchedAt: Date, now: Date) => unknown[]`; a capture without
  `fetchedAt` throws when a transform is given.

- [ ] **Step 1: Write the failing tests:**
  - `shiftDays(2026-12-15T14:55Z, 2026-12-18T16:00Z) === 3`; `shiftDays(2026-12-15T14:55Z, 2026-12-18T02:00Z) === 2`;
    `shiftDays(2026-12-15T14:55Z, 2026-12-15T14:55Z) === 0`.
  - On the real capture at `now = 2026-12-18T02:00Z`: a closure captured as 2026-12-15T21:00Z to 2026-12-16T06:00Z comes
    out 2026-12-17T21:00Z to 2026-12-18T06:00Z, status `active`. At `now = 2026-12-18T16:00Z` the same closure is
    2026-12-18T21:00Z to 2026-12-19T06:00Z, `planned`.
  - A `suspended` record stays `suspended`; the result still parses with `parseClosures('closures-planned')`; the input
    pages are deep-equal to a copy taken before.
  - `replaySource` with a transform calls it with the capture's `fetchedAt` and the clock.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm run check`.
- [ ] **Step 5:** Commit `feat(sources): staging replays closures moved onto today`.

### Task 3: Weather readings and what counts as bad

**Files:**
- Create: `src/issues/weather.ts`, `src/issues/types.ts`
- Test: `test/issues/weather.test.ts`, `test/fixtures/weather.json.gz` (one real answer: take it from the staging raw bucket,
  `raw/weather/`, with `aws s3 cp`; it is public forecast data)

**Interfaces:**
- Produces (in `types.ts`):
  ```ts
  export type Weather = 'snow' | 'ice' | 'fog' | 'gusts' | 'rain';
  export interface Hour { at: string; gustMph: number | null; visibilityM: number | null; snowCm: number | null; rainMm: number | null; tempC: number | null }
  export interface WeatherPoint { lat: number; lon: number; hours: Hour[] }
  ```
- Produces (in `weather.ts`):
  ```ts
  export function readWeather(pages: unknown[]): WeatherPoint[];          // one per point, in answer order; throws ShapeError on a broken shape
  /** The worst bad weather in one hour, with its value for the card ("55 mph", "150 m", "2 cm", "6 mm an hour", "-1 °C"); null when fine. */
  export function badWeather(hour: Hour): { weather: Weather; value: string } | null;
  export const WEATHER_WORDS: Record<Weather, string>;  // 'Snow', 'Ice risk', 'Fog', 'Strong gusts', 'Heavy rain'
  ```

- [ ] **Step 1: Write the failing tests:** on the fixture, `readWeather` gives as many points as `weather-points.json` and 48
  hours each; `badWeather` of `{ gustMph: 55 }` (rest null) is gusts "55 mph"; 49 mph is null; visibility 150 is fog, 200 is
  null; snow 0.1 and gusts 60 together is snow; temp -1 with rain 0.2 is ice, temp -1 with rain 0 is null, temp null with
  rain 5 is rain; a km/h gust of 81 in the answer reads as 50 mph. All-null hour is null (Review Focus 3).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm run check`.
- [ ] **Step 5:** Commit `feat(issues): read the weather and what counts as bad`.

### Task 4: Placing closures and weather on stretches

**Files:**
- Create: `src/issues/place.ts`
- Test: `test/issues/place.test.ts`, `test/issues/closures-placed-2026-12-15.txt` (written by the test on first run, then
  committed: one line per carriageway closure, `placed <ids>` or `unplaced <reason>`)

**Interfaces:**
- Consumes: `RoadIndex` (`run`, `byId`, `after`) and `loadNetwork` from `src/traffic/roads.ts`; `OPPOSITE` from
  `src/network/place.ts`; `nearestOn`, `kmBetween` from `src/network/geo.ts`; Task 1 `management`; Task 3 `WeatherPoint`.
- Produces:
  ```ts
  /** "M6 Southbound Jct 6 to Jct 5 carriageway closure" -> { road: 'M6', directions: ['southbound'], from: 'J6', to: 'J5', slip: false }. */
  export interface ClosurePlace { road: string; directions: string[]; from: string; to: string | null; slip: boolean }
  export function readClosurePlace(description: string): ClosurePlace | null;
  export type Placed = { stretches: string[] } | { unplaced: 'not on the network' | 'no direction' | 'unread' };
  /** Description first; line points second (within 50 m of a stretch of the named road and direction). */
  export function placeClosure(e: RoadEvent, roads: RoadIndex): Placed;
  export const isMainline = (e: RoadEvent): boolean;   // carriagewayClosures and not slip
  /** Index of the weather point nearest each stretch's middle point. */
  export function nearestPoints(roads: RoadIndex, points: [lat: number, lon: number][]): Map<string, number>;
  ```
  A description naming one junction only ("Jct 10") places on the stretch starting there in that direction. "Exit",
  "entry", "slip" or "link" sets `slip: true`; a slip closure places on the stretch ending at that junction (card only).

- [ ] **Step 1: Write the failing tests:**
  - `readClosurePlace` on "M6 Southbound Jct 6 to Jct 5 carriageway closure", "M25 Clockwise Jct 22 Exit Slip Road
    closure ", "M606 southbound Jct 1 to Jct 26 dedicated lane to M62 eastbound closure " (slip-like: `slip: true`),
    "A23 southbound Bolney exit slip road closure" (null: not a motorway junction place), and a made-up "M1 J10
    northbound and southbound carriageway closure" (`directions` both).
  - `placeClosure`: the M6 example gives `run('M6','J6','J5')` ids, all southbound; a closure with no direction word and
    a line gives `{ unplaced: 'no direction' }` (Review Focus 1); one naming both directions gives stretches of both.
  - On the capture: every one of the 292 carriageway closures is placed or unplaced, matching the committed text file;
    at least 60 of the 109 mainline ones are placed (a floor to catch a broken reader; raise it to the real count).
  - `nearestPoints` gives every network stretch an index, and a stretch near Exeter gets the point at `[50.685345,-3.496657]`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm run check`.
- [ ] **Step 5:** Commit `feat(issues): place closures and weather on stretches`.

### Task 5: Flood outlines and the stretches they touch

**Files:**
- Create: `src/issues/floods.ts`
- Modify: `scripts/build-stretches.ts` (move `simplify` to `src/network/geo.ts` and import it back)
- Test: `test/issues/floods.test.ts`, `test/fixtures/flood-area.json` (one real EA polygon answer, fetched once by hand from
  `https://environment.data.gov.uk/flood-monitoring/id/floodAreas/031WAF114/polygon`)

**Interfaces:**
- Produces:
  ```ts
  /** Outer rings as [lat, lon], from EA GeoJSON (Polygon or MultiPolygon, any Feature/FeatureCollection wrapping). */
  export type Outline = [lat: number, lon: number][][];
  export function readOutline(geojson: unknown): Outline;                  // throws ShapeError when there is no ring
  export const isShownFlood = (e: RoadEvent): boolean;                     // level 1-3, or the severity words
  export const isWarning = (e: RoadEvent): boolean;                        // level 1-2
  /** Stretches a flood touches: within `metres` of the outline (warnings 500) or passing through it (alerts 0). */
  export function stretchesTouching(outline: Outline, roads: RoadIndex, metres: number): string[];
  export interface OutlineCache {
    get(id: string): Promise<{ outline: Outline; fetchedAt: string } | { failedAt: string } | null>;
    put(id: string, value: { outline: Outline; fetchedAt: string } | { failedAt: string }): Promise<void>;
  }
  /** From the cache; fetched when missing, older than 30 days, or failed over 1 hour ago. A failed fetch is cached and gives null. */
  export async function outlineOf(id: string, cache: OutlineCache, fetchOutline: (id: string) => Promise<unknown>, now: Date): Promise<Outline | null>;
  ```
  Pre-filter by bounding box (outline box grown by `metres`) before any distance maths: 1,031 stretches times a few
  hundred ring points must stay well under a second.

- [ ] **Step 1: Write the failing tests:** `readOutline` on the fixture gives at least one ring of 4+ points, and on a
  MultiPolygon gives one ring per polygon; `stretchesTouching` with a hand-made square across the M6 near J19 gives the M6
  stretches there at 0 m and also a parallel stretch 300 m away at 500 m but not at 0 m; `outlineOf` fetches once and then
  reads the cache, refetches after 30 days, and after a failure returns null without fetching again within the hour (Review
  Focus 4); `isShownFlood` is false for level 4.
- [ ] **Step 2:** FAIL. **Step 3:** Implement; `npm run check` (the stretches script still builds the same file).
- [ ] **Step 4:** PASS. **Step 5:** Commit `feat(issues): flood outlines and the stretches they touch`.

### Task 6: Reading the issues

**Files:**
- Create: `src/issues/read.ts`
- Modify: `src/issues/types.ts`
- Test: `test/issues/read.test.ts`

**Interfaces:**
- Consumes: Tasks 1-5; `overdue`, `SOURCES`, `Environment` from `src/events/registry.ts`; `Freshness` from `src/events/types.ts`.
- Produces (types):
  ```ts
  export type IssueKind = 'closed' | 'roadworks' | 'weather' | 'flood';
  export type IssueSource = 'closures' | 'weather' | 'floods';
  export interface Issue {
    source: IssueSource; id: string; kind: IssueKind;
    what: string;          // "Closed", "Lane closures", "Strong gusts", "Flood warning"
    detail: string;        // the description, the value ("Gusts up to 55 mph"), the flood area's name
    start: string | null; end: string | null;
    confirmed: boolean;    // false for "Due now, not yet confirmed"
    weather?: Weather;     // weather only
  }
  export interface StretchIssues { id: string; now: Issue[]; comingUp: Issue[]; worst: 'closed' | null; symbol: Weather | 'flood' | null }
  export interface SourceState { readAt: string | null; late: boolean; replayOf?: string }
  export interface IssuesFile {
    generatedAt: string;
    sources: Record<IssueSource, SourceState>;
    stretches: StretchIssues[];   // only those with something, sorted by id
    floods: { id: string; title: string; place: string; warning: boolean; outline: [lon: number, lat: number][][] | null }[];
    counts: { closed: number; floods: number; weather: Partial<Record<Weather, number>> };  // stretches
    unplaced: number;
  }
  export type InForceRule = 'active' | 'planned-in-window';
  ```
- Produces: `readIssues(i: { closures: RoadEvent[]; floods: RoadEvent[]; weather: WeatherPoint[] | null; outlines: Map<string, Outline | null>; fresh: Map<SourceName, Freshness>; roads: RoadIndex; points: Map<string, number>; now: Date; env: Environment; rule: InForceRule; closuresReplayOf?: string }): IssuesFile`
  and `export const IN_FORCE_RULE: InForceRule` (from Task 1 Step 0).
  Closures: in force = per rule, and end not passed; `planned` inside its window under rule `'active'` is in `now` with
  `confirmed: false` and does not set `worst`. Coming up = start within `COMING_UP_MS`. Mainline in force sets
  `worst: 'closed'`; everything else is `kind: 'roadworks'`. Weather: `now` from the hour containing `now`, `comingUp` one
  issue per kind with its first hour and highest value in the next 12 hours. Floods: `now` only. `late` from `overdue()`
  for the source's names (`closures-planned` and `closures-unplanned` together: late if either is). Flood outlines in the
  file simplified to 100 m, 5 decimals.

- [ ] **Step 1: Write the failing tests** (fixed clock, hand-made events on real stretch ids, plus one run on the captures):
  - Active mainline closure ending in 3 hours → `worst: 'closed'`, in `now`, `confirmed: true`; same but end passed → absent.
  - Planned, inside window, rule `'active'` → in `now`, `confirmed: false`, `worst: null`; rule `'planned-in-window'` →
    `worst: 'closed'`.
  - Planned starting in 11 h 59 m → in `comingUp`; in 12 h 1 m → absent.
  - Slip-road closure in force → `kind: 'roadworks'`, `worst: null`.
  - Gusts 55 mph this hour → `symbol: 'gusts'`, `counts.weather.gusts === 1` for one stretch; snow at 03:00 tomorrow
    within 12 h → `comingUp` "Snow" with that start.
  - A flood warning touching two stretches → both `symbol: 'flood'` unless weather is there too (weather wins the symbol);
    `counts.floods === 2`; a flood with outline `null` is in `floods` with `outline: null` and counted in no stretch.
  - Freshness older than `overdueAfterMinutes` → `late: true`; `closuresReplayOf` passes through.
  - The captures (closures shifted with Task 2 to a fixed night, the floods fixture, the weather fixture) give the same
    output twice, and `issues.json` gzipped under 100 KB.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm run check`.
- [ ] **Step 5:** Commit `feat(issues): what is in force now and what comes next`.

### Task 7: The issues reader

**Files:**
- Create: `src/issues/run.ts`, `src/handlers/issues.ts`, `src/store/outlines.ts` (S3 `OutlineCache` under `cache/flood-areas/<id>.json`)
- Modify: `src/metrics.ts` (an embedded-metric line: `IssuesUnplaced`, `IssuesClosed`, same namespace and dimension)
- Test: `test/issues/run.test.ts`, `test/handlers/issues.test.ts`, `test/store/outlines.test.ts`

**Interfaces:**
- Consumes: Task 6 `readIssues`; `EventStore.readEvents`, `readFreshness` (`src/store/events.ts`); `unpackCapture`; Task 5 `outlineOf`.
- Produces:
  ```ts
  export const ISSUES = 'live/issues.json';
  /** The newest raw weather answer: lists raw/weather/<today>/ then <yesterday>/; null when neither has one. */
  export async function newestWeather(s3: S3Client, bucket: string, now: Date): Promise<unknown[] | null>;
  export async function runIssues(d: {
    events: Pick<EventStore, 'readEvents' | 'readFreshness'>; weather(): Promise<unknown[] | null>;
    outlines: OutlineCache; fetchOutline(id: string): Promise<unknown>;
    write(body: IssuesFile): Promise<void>; roads: RoadIndex; now: () => Date; env: Environment;
    closuresReplayOf?: string; log(line: object): void;
  }): Promise<{ stretches: number; closed: number; unplaced: number }>;
  ```
  Handler: an SQS handler; whatever the batch holds, one run. Env: `ENVIRONMENT`, `SITE_BUCKET`, `RAW_BUCKET`,
  `SOURCES_TABLE`, optional `CLOSURES_REPLAY_OF`. Network bundled as in the traffic reader. Writes with
  `Cache-Control: public, max-age=30`. No version guard: every run reads the whole current store, so the last write is
  as good as any. Each unplaced closure's description is logged once a run as `{ unplaced: '<description>', reason }`.
  Weather that fails to read (`ShapeError`) logs and gives `weather: null` (the source shows late in time), it does not throw.

- [ ] **Step 1: Write the failing tests** (in-memory store and cache): one write per run with `generatedAt === now`;
  a missing weather answer gives no weather issues and no throw; a flood outline fetch that throws caches a failure and
  the run succeeds; the store throwing makes the run throw (SQS retries). Handler test with `aws-sdk-client-mock`: an
  SQS event of 3 records gives one PutObject to `live/issues.json`. `newestWeather` picks the largest key of today.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm run check`.
- [ ] **Step 5:** Commit `feat(issues): the issues reader Lambda`.

### Task 8: Infrastructure

**Files:**
- Modify: `infra/config.ts` (`names`: `issuesReader`, `issuesQueue` both `${PROJECT}-${env}-issues`, `issuesDeadLetters`
  `${PROJECT}-${env}-issues-dead`, `issuesPipe` `${PROJECT}-${env}-issues`; `EnvConfig.closuresReplayOf?: string`, staging
  `'2026-12-15'`), `infra/sources-stack.ts` (table `stream: NEW_IMAGE`; the reader and its parts, only when `config.site`),
  `infra/app.ts` (pass the site bucket to the sources stack, which already deploys after the site stack)
- Test: `test/infra/issues.test.ts`

**Interfaces:**
- Consumes: Task 7 handler `src/handlers/issues.ts`; the alerts topic; `lambda(..., { copyFiles })` from `infra/lambda.ts`.

- [ ] **Step 1: Write the failing CDK assertion tests** (staging synthesised; production synthesised without a site):
  - The sources table has a stream (`NEW_IMAGE`).
  - An `AWS::Pipes::Pipe` from the stream to the queue, with a filter that passes only items whose `sk` begins with
    `EVENT#` (`{"dynamodb":{"Keys":{"sk":{"S":[{"prefix":"EVENT#"}]}}}}`), batch window 30 s, starting position LATEST.
  - An `AWS::Scheduler::Schedule` `rate(15 minutes)` targeting the queue.
  - Queue: redrive to the dead-letter queue, `maxReceiveCount: 3`, visibility 300 s, SQS-managed encryption, SSL only;
    dead-letter queue keeps 14 days.
  - The reader: SQS event source, batch 10, `MaximumConcurrency: 2`, timeout 50 s, env as Task 7.
  - The reader's role: `dynamodb:Query` and `dynamodb:GetItem` on the table; `s3:ListBucket` on the raw bucket with
    prefix `raw/weather/`, `s3:GetObject` on `raw/weather/*`, `s3:GetObject` and `s3:PutObject` on `cache/flood-areas/*`;
    `s3:PutObject` on the site bucket's `live/issues.json` only. Nothing else.
  - Alarms to the alerts topic, OK actions too: dead letters `>= 1` over 5 minutes; reader `Errors >= 3` over 30 minutes.
  - Production: no pipe, queue, schedule or reader; its table has the stream too, so the table does not change at launch.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `ALERT_EMAIL=test@example.com npm run synth` lists the
  same stacks as before; `npm run check`.
- [ ] **Step 5:** Commit `feat(infra): issues reader behind a queue, fed by the sources table and a schedule`.

### Task 9: Local files, the issues script, the smoke test

**Files:**
- Create: `scripts/issues.ts`
- Modify: `scripts/recorded-signs.ts` (write `issues.json` from the fixtures, closures shifted so the recording's night
  has closures in force, `@now@` placeholders as the traffic files), `tools/home-preview/replay.sh` and `nginx.conf`
  (serve `issues.json`, 30 s), `e2e/recording.ts` (serve it), `scripts/smoke.sh` (where there is a site:
  `live/issues.json` exists and `generatedAt` is within 20 minutes), `package.json` (`"issues": "tsx scripts/issues.ts"`)
- Test: `test/scripts/issues.test.ts` (the pure part)

**Interfaces:**
- Produces: `summariseIssues(file: IssuesFile): string[]` (one line per source: read at, late, replay; counts; then
  "unplaced: N"); CLI `npm run issues -- local` reads `.local/live/issues.json`, `npm run issues -- staging` reads the
  staging site bucket, and with `--unplaced` lists the reader's last unplaced lines from CloudWatch Logs Insights.

- [ ] **Step 1:** Failing test for `summariseIssues` on a Task 6 output. **Step 2:** FAIL. **Step 3:** Implement the changes.
- [ ] **Step 4:** PASS; `npm run recorded-signs` writes `issues.json`; `npm run issues -- local` prints; `npm run check`.
- [ ] **Step 5:** Commit `feat(issues): local issues file, issues script, smoke check`.

### Task 10: Closures, symbols and flood areas on the map, and the checkpoint

**Files:**
- Create: `web/src/map/issues.ts`, `web/src/map/symbols.ts` (the five weather symbols and the water symbol, drawn to a
  canvas as map images like `image.ts`)
- Modify: `web/src/live.ts` (`LiveState.issues: IssuesFile | null`; poll `issues.json` in the same cycle; a bad, missing
  or over-20-minutes-old file keeps the last good one, or none), `web/src/map/traffic.ts` (`bandFeatures` takes issues too:
  a stretch's band is the worst of the signs' trouble and `worst: 'closed'`; a closure-only band is the whole stretch
  from km 0 and is stale when `sources.closures.late`), `web/src/map/style.ts` (flood area fill and outline under the roads
  from zoom 8; symbol layer above bands, under signs, from zoom 8), `web/src/main.ts`, `DESIGN.md`
- Test: `test/web/issues.test.ts`, `test/web/traffic.test.ts`, `test/web/live.test.ts`

**Interfaces:**
- Consumes: Task 6 `IssuesFile`; 3a `Lines`, `bandFeatures`, `addBands`.
- Produces:
  ```ts
  export function symbolFeatures(issues: IssuesFile, lines: Lines): FeatureCollection<Point, { id: string; symbol: Weather | 'flood'; late: boolean }>;  // at each stretch's middle
  export function floodFeatures(issues: IssuesFile): FeatureCollection<Polygon, { id: string; warning: boolean }>;     // warnings with an outline only
  export function addIssues(map: Map, before: string, theme: Theme): void;  // sources 'issues-symbols', 'issues-floods'
  export function updateIssues(map: Map, issues: IssuesFile | null, lines: Lines): void;
  export function symbolAt(map: Map, point: { x: number; y: number }, reach: number): string | undefined;  // stretch id
  ```
  `bandFeatures(traffic: TrafficFile | null, issues: IssuesFile | null, lines: Lines, stale: boolean)`.

- [ ] **Step 1:** Failing tests: a stretch with a signs queue and `worst: 'closed'` gives one `closed` feature; closure only
  gives `closed` from km 0; late closures give `stale`; no issues file still draws the signs' bands (Review Focus 5); an
  issues file 21 minutes old is refused by `live.ts`; `symbolFeatures` has one point per stretch with a symbol;
  `floodFeatures` leaves out alerts and outlines that are `null`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement; symbol icon-offset to the left of travel (the markers' side) so it never
  covers the road. **Step 4:** PASS; `npm run check`.
- [ ] **Step 5: CHECKPOINT with Michael.** Start the home preview (`npm run home-preview`, :8121) with the recording's
  issues, add it to `~/code/site-monitor/sites.yaml` and `npm run sync:kuma`. Send him the link to compare the symbol
  drawings and size, the dotted leader against no leader, and the water hatch, day and night (a `?issues=` switch in the
  preview only, removed after). Record his choice and the measured contrast in DESIGN.md. Then stop the preview, remove
  its monitor entry, `sync:kuma`.
- [ ] **Step 6:** Commit `feat(web): closures, weather and flood symbols on the map`.

### Task 11: The stretch card

**Files:**
- Modify: `web/src/panel.ts` (`renderStretch` takes the stretch's issues and the sources), `web/src/main.ts` (a tap on a
  symbol opens the card; marker beats band beats symbol under the finger), `DESIGN.md`
- Test: `test/web/panel.test.ts`

**Interfaces:**
- Produces: `renderStretch(el, id, traffic, holdUp, signs, checkedAt, now, onShow, cleared, issues?: { stretch: StretchIssues | null; sources: IssuesFile['sources'] })`
  (the new argument last, so 3a's calls stay valid); `issueTime(i: Issue, now: Date): string` ("21:00 to 06:00",
  "Fri 21:00 to Sat 06:00", "from 03:00").

- [ ] **Step 1:** Failing tests (clock fixed at 2026-12-17T22:10Z):
  - Closure only: heading "M4 westbound, J12 to J11"; hatched swatch and "Closed 21:00 to 06:00"; its description and
    "National Highways closures"; then "Signs: no warnings on the signs here, checked at 22:09".
  - Signs say queue and a closure is there: the swatch is hatched (worst wins), the signs' line as 3a, the closure under it.
  - "Also here now": gusts "Gusts up to 55 mph at 22:00, forecast. Open-Meteo"; a flood "Flood alert: <area>.
    Environment Agency"; a planned closure in its window "Due now, not yet confirmed".
  - "Coming up, next 12 hours": soonest first; absent when empty.
  - `issueTime` across midnight and on another weekday; times in UK time (a test in BST, 2026-07-01, too).
  - Closures late → their lines say "late, last read 14:30"; replay → "replayed from 15 December".
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm run check`.
- [ ] **Step 5:** Commit `feat(web): the stretch card shows closures, weather and floods`.

### Task 12: Now on the motorways

**Files:**
- Modify: `web/src/list.ts` (`listFor` takes `issues`; a `summary` above the hold-ups at zoom < 8 with nothing picked),
  `web/src/main.ts` (a summary line fits the map to its stretches and flood outlines, no fading), `DESIGN.md`
- Test: `test/web/list.test.ts`

**Interfaces:**
- Produces: `listFor(...)` result gains `summary: { kind: 'closed' | 'floods' | Weather; text: string; source: string; stretches: string[]; late: boolean }[]`;
  `renderSummary(list: HTMLElement, summary, onFit: (stretches: string[]) => void): void`.

- [ ] **Step 1:** Failing tests: with 14 closed, 4 flood and 6 gusts stretches the summary is three lines in the order
  closed, floods, weather kinds by priority, texts "Closed: 14 stretches", "Floods: 4 stretches", "Strong gusts: 6
  stretches", sources as in Global Constraints; a kind with 0 has no line; "1 stretch" singular; a late source's line has
  `late: true` and shows "late, last read HH:MM"; zoomed in, or during a ripple, no summary.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm run check`.
- [ ] **Step 5:** Commit `feat(web): now on the motorways`.

### Task 13: Browser tests and speed

**Files:**
- Create: `e2e/issues.spec.ts`
- Modify: `e2e/speed.spec.ts`

- [ ] **Step 1:** Tests on the recording: a closure band renders (`bands-closed` features > 0 on a closure-only stretch);
  a weather symbol opens its card with "Also here now"; a `#stretch=` link to a closed stretch shows "Closed" and "National
  Highways closures"; the summary line fits the map; an `issues.json` 21 minutes old shows no symbols but the signs'
  bands remain; axe finds nothing new.
- [ ] **Step 2:** `npm run e2e:container` → PASS in all browsers.
- [ ] **Step 3:** Speed with symbols, flood areas and closures on stays within `e2e/speed-limit.ts`.
- [ ] **Step 4:** Commit `test(e2e): closures, symbols, flood areas, the summary`.

### Task 14: Ship to staging and close

- [ ] **Step 1:** Whole-branch review (`/code-review` or superpowers requesting-code-review); fix what it finds.
- [ ] **Step 2:** Merge to `master` (superpowers finishing-a-development-branch); CI deploys staging; watch it green end
  to end, including the smoke test's issues check.
- [ ] **Step 3:** Alarm drill: one message straight into the staging issues dead-letter queue; the email arrives; purge;
  the all-clear arrives. Record in RUNBOOK, Drills. Check the reader's log shows a run at least every 15 minutes.
- [ ] **Step 4:** `npm run issues -- staging --unplaced`; note what to fix later in README.
- [ ] **Step 5:** CHECKPOINT: Michael uses https://signs-staging.bromputers.co.uk on his phone in the evening (closures
  in force): hatched closures, a weather or flood symbol, a card with "Coming up", the summary; `?measure` on wifi within
  stage 2's limits.
- [ ] **Step 6:** Cost: after a week, Cost Explorer (tag `project`) for the reader, pipe, queue and table reads; under
  0.50 USD a month, written in README.
- [ ] **Step 7:** RUNBOOK (the issues reader, its queue, pipe, schedule, alarms; launch checklist gains "issues reader on
  with the site" and "planned closures every 10 minutes when closures go live"), README (status, next step: stage 4),
  DESIGN.md changelog, design log. Commit and push.
