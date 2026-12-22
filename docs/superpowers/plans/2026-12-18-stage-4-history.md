# Stage 4: history, problem areas and replay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task (inline, Michael's
> standing choice). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replay any past moment on the map, rank the stretches that queue most on a page of their own, and say in the live card when
a queue is unusual, all made from the raw snapshots.

**Architecture:** A history Lambda remakes the current and previous UTC hour every 15 minutes with the live map's own reading code. It
writes replay files to the site bucket and gzipped JSON lines for Athena to the raw bucket. A nightly Lambda runs Athena and writes
`areas.json` and `week.json`. The page gets a second source of `LiveState` (replay), a time bar, and `problem-areas.html`.

**Tech Stack:** TypeScript, Vitest, AWS CDK (Lambda Node 24 arm64, EventBridge Scheduler, Glue, Athena, CloudWatch), MapLibre GL, Vite
(two pages), Playwright. One new dependency: `@aws-sdk/client-athena`.

**Spec:** `docs/superpowers/specs/2026-12-18-stage-4-history-design.md` (read it first; it wins on what, this plan decides how).

## Global Constraints

- AWS eu-north-1 only. Under 1 USD a month for both environments. No em dashes in AWS names or descriptions. Tags and logs as everywhere.
- Stored in UTC, shown in UK time, right across both clock changes. The first moment is 2026-12-18 11:14 UTC.
- The history job is pure in its inputs: the same raw files give the same output bytes. It never calls another service.
- Time without data is never counted as clear. A check is missing from 5 minutes without one.
- A queue or slow message set more than 12 hours ago paints nothing; closures are left alone.
- Hours queued ranks; slow time and closures never do. Queue spans under 10 minutes are not a "time queued"; gaps under 15 minutes join.
- Period 28 days; per week from 7 days on, plain totals before. "Usual": last 8 counted days of that weekday, at least 4, hours with at least
  45 known minutes, without bank holidays and 21 December to 3 January.
- Copy: "Replay, not live"; "Back to live"; "Problem areas"; "When it usually queues"; "Busier than usual: queued on 1 of the last 5 Mondays at
  17:00"; "Early figures: one bad week still counts for a lot"; "Read from what the signs said. Queue messages older than 12 hours are left
  out."
- Red is for trouble only. DESIGN.md holds the look; load `distinctive-frontend-design` before Tasks 10, 11 and 12.
- Production deploys only on Michael's word, by the workflow. Weather in production is NOT part of this plan (Open-Meteo's terms are open).

## Review Focus

1. Staging replays signs set on 2026-12-15: the 12-hour rule must compare with the newest set time in the snapshot, not the clock, or
   staging loses every queue. Test in Task 2.
2. A replay link to a moment before the first, in a gap, in the future, or with a broken time: nearest known moment and a word about it, or
   live; never an empty map. Test in Task 9.
3. 28 March 2027 has no 01:00 to 02:00 in the UK and 31 October 2027 has it twice: the bar, the week grid and "usual" must not shift or
   double an hour. Tests in Tasks 3 and 6.
4. Dragging fast over many hours: an old answer arriving late must not replace the newer moment. Test in Task 9.
5. A second tab or a phone asleep in replay: it must not quietly turn live, nor live data be drawn into the past. Test in Task 9.

## Files

| File | Holds |
|---|---|
| `src/history/types.ts` | `Picture`, `ReplayHour`, `Span`, `DaysFile`, `AreasFile`, `WeekFile`, `Sums` |
| `src/history/replay.ts` | pack pictures into an hour file and read one back; no Node imports, the page uses it |
| `src/history/hour.ts` | raw inputs of an hour to pictures, spans and known time (pure) |
| `src/history/raw.ts` | finds and reads an hour's raw files in S3 |
| `src/history/run.ts` | one run: hours in, files out |
| `src/history/sums.ts` | sums to `areas.json` and `week.json`; the same sums in code, as the check on the SQL |
| `src/history/queries.ts` | the SQL, and running it |
| `src/uk.ts` | UK days and hours from UTC; no Node imports |
| `src/handlers/history.ts`, `src/handlers/nightly.ts` | the two Lambdas |
| `infra/history-stack.ts` | everything in AWS for this stage |
| `scripts/history.ts` | build locally, remake a range, compare, copy checks from the logs |
| `web/src/replay.ts`, `web/src/timebar.ts` | the past as `LiveState`; the bar |
| `web/problem-areas.html`, `web/src/areas.ts`, `web/src/usual.ts` | the page; the "usual" line |

---

### Task 1: The collector keeps a record of each check (ships first, alone)

**Files:** Modify `src/collect.ts`, `src/store/raw.ts`, `e2e/traffic.spec.ts`; create `scripts/history.ts`. Test: `test/collect.test.ts`, `test/store/raw.test.ts`,
`test/scripts/history.test.ts`.

**Interfaces:**
- Produces: `CHECKS_PREFIX = 'raw/checks/'`; `RawStore.checked(at: Date): Promise<void>` writes an empty object `raw/checks/2026/12/18/1455`.
  Only for an unchanged snapshot: a changed one has its own file. `npm run history -- checks <env> --from <ISO> --to <ISO>`.

- [ ] **Step 1: Fix the flaky browser test** named in README item 8: in "a hold-up link fades every other band", measure `both` only when two readings
  250 ms apart are equal. Run `npm run e2e:container -- --project=webkit-desktop --repeat-each=10 traffic.spec.ts`: 10 of 10 pass.
- [ ] **Step 2: Failing tests** in `collect.test.ts`: "an unchanged snapshot is recorded as a check", "a changed one is not, its snapshot says so", "a
  refused one is not", and "a check that cannot be written does not fail the run" (`checked` rejects; the outcome is still `unchanged`, live files are
  still published). In `raw.test.ts`: the key above, empty body.
- [ ] **Step 3: Implement.** In `collect()`, after `live.publish` in the unchanged branch; a failure goes to the log as `{"check": "<message>"}`. The
  collector already may write `raw/*`.
- [ ] **Step 4: The script's `checks` command**: CloudWatch Logs Insights on the collector's log, `outcome = "unchanged"`, in pieces of 6 hours (a query
  gives at most 10,000 rows), and writes the check objects that are missing. `--dry-run` prints how many. Test the pure part
  `checkKeys(rows: { timestamp: string }[]): string[]`: one key a minute, duplicates joined.
- [ ] **Step 5:** `npm run check` passes. Commit `feat(collector): keep a record of every good check`.

### Task 2: Stuck signs paint nothing

**Files:** Modify `src/traffic/read.ts`. Test: `test/traffic/read.test.ts`.

**Interfaces:** Produces `STUCK_AFTER_MS = 12 * 3_600_000` in `src/traffic/read.ts`. `readTraffic`'s signature stays.

- [ ] **Step 1: Failing tests:** a "QUEUE / AHEAD" set 12 h 1 min before the newest set time in `latest.lit` gives no trouble on its stretch; at 11 h 59 min it does; the
  same for a named run ("M6 J18-J16 / DELAYS") and its hold-up; "M25 J7-J5 / CLOSED" 10 days old still paints; the saved 2026-12-15 capture read with `readAt`
  three days later gives the same queues as read on the day; one sign set in the future (after `readAt`) does not make the others stuck; a set time
  that cannot be read is not stuck.
- [ ] **Step 2: Implement.** The reference is the newest set time that is not after `readAt`. A stuck sign is left out of trouble and of `naming`; it keeps its board.
- [ ] **Step 3: Check a full real day** with a throwaway script in the scratchpad over production's raw signs of 2026-12-19: list every message the rule
  silences, with its age. Expected: the queue signs in spec section 2. Any slow message that is plainly still true goes to Michael before
  shipping.
- [ ] **Step 4:** `npm run check`; update tests that pinned counts from old messages, saying why in the commit. Commit `fix(traffic): a message nobody switched off no longer paints the road`.
- [ ] **Step 5: CHECKPOINT, Michael's word for production.** Merge Tasks 1 and 2 to `master`, staging green, run the production workflow. Then `npm run history -- checks
  production --from 2026-12-18T11:14Z --to <deploy time>` (before 2027-01-01, when the logs go). Check: M60 J25-J24 is no longer red from M60/9517B, and `raw/checks/` grows.

### Task 3: Pictures, hour files and UK time

**Files:** Create `src/history/types.ts`, `src/history/replay.ts`, `src/uk.ts`. Test: `test/history/replay.test.ts`, `test/uk.test.ts`.

**Interfaces:** Produces:

```ts
export interface Picture { at: string; signsFile: string; lit: LatestFile['lit']; traffic: TrafficFile; issues: IssuesFile | null }
export interface Changed<T> { set: T[]; gone: string[] }
export interface Step {
  at: string; signsFile?: string; lit?: Changed<LatestFile['lit'][number]>;
  traffic?: Omit<TrafficFile, 'stretches'> & { stretches: Changed<StretchTraffic> };
  issues?: IssuesFile;
}
/** history/replay/2026-12-18/17.json */
export interface ReplayHour {
  hour: string; rules: string; recorded: boolean; start: Picture | null; steps: Step[];
  known: [from: string, to: string][];
}
export function packHour(h: { hour: string; rules: string; recorded: boolean; pictures: Picture[]; known: ReplayHour['known'] }): ReplayHour;
/** The newest picture at or before `at`; null before the first. */
export function pictureAt(hour: ReplayHour, at: string): Picture | null;
// src/uk.ts
export function ukParts(at: Date): { date: string; weekday: number; hour: number; minute: number }; // weekday 0 is Monday
export function ukDay(date: string): { start: Date; end: Date }; // 23, 24 or 25 hours apart
export function nextDate(date: string, by: number): string;
```

- [ ] **Step 1: Failing tests, replay:** for three made-up pictures and for the saved signs capture with changes, `pictureAt(packHour(...), p.at)` equals each `p` (deep equal, signs
  and stretches sorted by id); a sign going dark, coming back, and only its `setAt` changing; a time between two steps gives the earlier; before the first gives null.
- [ ] **Step 2: Failing tests, UK time:** `ukDay('2027-03-28')` is 23 hours, `ukDay('2027-10-31')` 25, `ukDay('2026-12-18')` 24; `ukParts` of `2027-06-01T23:30Z` is 2 June,
  00:30.
- [ ] **Step 3: Implement,** `npm run check`, commit `feat(history): hour files that give back every picture`.

### Task 4: Reading an hour

**Files:** Create `src/history/hour.ts`. Test: `test/history/hour.test.ts`.

**Interfaces:** Consumes Task 3, `parsePages`, `liveFiles`, `readTraffic`, `readIssues`, `SOURCES[name].definition.parse`, `readWeather`. Produces:

```ts
export interface RawHour {
  hour: Date;
  signs: { at: Date; signs: Sign[] }[];          // the newest before the hour, then those in it
  checks: Date[];                                // in the hour and the 5 minutes before it
  sources: Partial<Record<'closures-planned' | 'closures-unplanned' | 'floods' | 'weather', { at: Date; pages: unknown[] }[]>>;
  outlines: Map<string, Outline | null>;
}
export interface Span { stretch: string; state: Trouble; source: 'signs' | 'closures'; cause: Kind | 'speed' | 'closures'; start: string; end: string }
export interface HourRead { replay: ReplayHour; facts: { file: string; signs: SignFacts[] }[]; spans: Span[]; knownMinutes: number; queued: (number | null)[] }
export const RULES: string; // raised by hand when a reading rule changes; 'YYYY-MM-DD'
export function readHour(raw: RawHour, o: { now: Date; roads: RoadIndex; env: Environment; recorded: boolean }): HourRead;
```

- [ ] **Step 1: Failing tests.** Known time: a check or snapshot is good until 5 minutes after it, no longer; an hour with checks all through is 60 known minutes though no
  sign changed; off from 17:20 to 17:40 gives two known pieces; nothing known gives `start: null` and no spans; the current hour is known only up to `now`.
  Spans: cut at the hour and at unknown time; a stretch going queue, slow, clear, queue gives three spans; `cause` is the kind of the sign that gives the worst state (first
  by id on a tie), `speed` when no sign does; a National Highways closure in force gives its own span beside a queue. `queued`: four quarters, the
  most stretches queueing at once in each, null where nothing is known.
- [ ] **Step 2: Failing test, the spec's key one:** over a real hour (12 production snapshots saved as `test/fixtures/history-hour.json.gz`, at most 3 MB, the NH pages only), every picture
  from the replay file equals `readTraffic` and `liveFiles` run on that snapshot directly.
- [ ] **Step 3: Implement.** Issues at each quarter hour and at the hour's start, from the newest raw answer at or before it; `Freshness` from those times. Closures captures are moved with
  `shiftClosures` already at collection, so nothing is shifted here.
- [ ] **Step 4:** `npm run check`, commit `feat(history): read an hour from its raw snapshots`.

### Task 5: The history run and its Lambda

**Files:** Create `src/history/raw.ts`, `src/history/run.ts`, `src/handlers/history.ts`; modify `src/metrics.ts`. Test: `test/history/run.test.ts`, `test/history/raw.test.ts`, `test/metrics.test.ts`.

**Interfaces:** Produces:

```ts
export interface DaysFile { first: string; last: string; days: Record<string /* UTC date */, (number | null)[] /* 96 quarters */> }
export function readRawHour(s3: S3Client, bucket: string, hour: Date, names: SourceName[]): Promise<RawHour>;
export function runHistory(d: { hours: Date[]; now: Date; read(hour: Date): Promise<RawHour>; files: LiveFiles; putRows(key: string, rows: object[]): Promise<void>;
  roads: RoadIndex; env: Environment; recorded: boolean }): Promise<{ hours: number; last: string | null }>;
// handler event: {} (this hour and the one before) or { from: string; to: string } (whole UTC hours, at most 6)
```

Keys: site bucket `history/replay/<date>/<HH>.json`, `history/signs-<hash>.json` (immutable), `history/days.json`; raw bucket `history/spans/day=<date>/<HH>.json.gz` and
`history/coverage/day=<date>/<HH>.json.gz` (`{"hour": "...", "known_minutes": 60}`).

- [ ] **Step 1: Failing tests:** two runs of one hour write the same bytes; the newest snapshot before the hour is found on the day before; `days.json` is changed only over the version
  read and tried again when lost (as `runReader` does), and keeps the other days; facts are written before the hour that names them; an hour without any raw files
  writes an unknown hour and no error; more than 6 hours is refused; Cache-Control is `max-age=60` for an hour younger than 2 hours and for `days.json`, else `max-age=3600`.
- [ ] **Step 2: Implement.** Read raw files 8 at a time. The metric line `HistoryHours` (count) with the `Environment` dimension, like the others.
- [ ] **Step 3:** `npm run check`, commit `feat(history): write the hour files every 15 minutes`.

### Task 6: Sums, areas.json and week.json

**Files:** Create `src/history/sums.ts`. Test: `test/history/sums.test.ts`.

**Interfaces:** Produces:

```ts
export interface StretchSums {
  stretch: string; queuedMinutes: number; slowMinutes: number; timesQueued: number; longestMinutes: number; longestStart: string | null; closedDays: number;
  /** 168 numbers, Monday 00:00 first, UK time: minutes queued in the period; and on how many of the counted days it queued 10 minutes or more. */
  minutes: number[]; usualDays: number[];
}
export interface Sums { since: string; days: number; knownMinutes: number[] /* 168 */; countedDays: number[] /* 168, at most 8 */; stretches: StretchSums[] }
export interface AreasFile { generatedAt: string; since: string; days: number; perWeek: boolean; areas: (Omit<StretchSums, 'minutes' | 'usualDays'>)[] }
export interface WeekFile { generatedAt: string; since: string; days: number; notUsual: string[] /* dates from today to a year on */; countedDays: number[]; knownMinutes: number[];
  stretches: Record<string, { minutes: number[]; usualDays: number[] }> }
export function isUsualDay(date: string, bankHolidays: Set<string>): boolean;
export function sumsInCode(i: { spans: Span[]; coverage: { hour: string; known_minutes: number }[]; bankHolidays: Set<string>; today: string }): Sums;
export function areasFile(s: Sums, now: Date): AreasFile;
export function weekFile(s: Sums, bankHolidays: Set<string>, now: Date): WeekFile;
```

- [ ] **Step 1: Failing tests:** the period ends with yesterday in UK time; spans joined across hour files count as one time queued; 9 minutes is none, two of 10 with 14 minutes between are one, with
  15 two; a join never crosses unknown time; slow never ranks; a closure from signs and one from National Highways on one day are one closed day, across midnight two; 6 days gives plain totals,
  7 per week (minutes x 7 / days, whole minutes); `days` counts dates with any known time; 25 December and 28 December (bank holiday) are not usual, 4 January is; 44 known minutes does not count, 45 does; the ninth last Monday is not used; on 31 October 2027 the hour 01:00 has up to 120 minutes known
  and counts as one day; on 28 March 2027 Sunday 01:00 gets nothing. Areas are sorted by `queuedMinutes`, then id, and only those above 0.
- [ ] **Step 2: Implement,** `npm run check`, commit `feat(history): which stretches queue most, and when`.

### Task 7: The same sums in Athena, every night

**Files:** Create `src/history/queries.ts`, `src/handlers/nightly.ts`; modify `package.json`, `src/metrics.ts`. Test: `test/history/queries.test.ts`.

**Interfaces:** Produces `sumsQueries(o: { database: string; today: string; notUsual: string[] }): { coverage: string; stretches: string; times: string; closed: string }`,
`runQuery(athena: AthenaClient, o: { sql: string; workgroup: string; timeLeftMs(): number }): Promise<Record<string, string>[]>` (polls each second, pages through all rows, throws with Athena's reason),
`sumsFromRows(rows): Sums`.

- [ ] **Step 1: Failing tests:** `runQuery` with a mocked client: two pages; FAILED throws its reason; out of time stops the query and throws. `sumsFromRows` on rows typed in by hand. The SQL only reads `day` partitions from 57 days back (`day >=` in every query), and dates are checked against `^\d{4}-\d\d-\d\d$` before they go in.
- [ ] **Step 2: Implement.** UK hours with `at_timezone(from_iso8601_timestamp(start), 'Europe/London')`; times queued with `lag()` over the stretch and a running sum of starts (gaps and islands); one row a stretch, its 168 numbers as a JSON map in
  one column. Bank holidays from the newest raw answer under `raw/holidays/` with `parseHolidays`; none found: log it and go on with Christmas only. Write `history/week.json`, then
  `history/areas.json`, `max-age=3600`.
- [ ] **Step 3:** `npm run check`, commit `feat(history): add the days up with Athena`.

### Task 8: Infrastructure

**Files:** Create `infra/history-stack.ts`; modify `infra/config.ts`, `infra/app.ts`, `infra/data-stack.ts`, `infra/site-stack.ts`, `infra/github-stack.ts`, `scripts/smoke.sh`, `scripts/deploy-site.sh`. Test: `test/infra/history-stack.test.ts`
and the tests beside the changed files.

**Interfaces:** Produces `EnvConfig.history: boolean` (true in both; needs a site), `names(env)`: `historyStack`, `history`, `nightly`, `historyWorkgroup` (all `motorway-signs-<env>-...`), `historyDatabase` (`motorway_signs_<env>`).

- [ ] **Step 1: Failing tests:** no history stack with `history: false` or without a site; `stacksOf` lists it last; history Lambda every 15 minutes at 4, 19, 34 and 49 past, 2048 MB, 5 minutes; nightly at 04:30 Europe/London, 10 minutes;
  Glue tables `spans` and `coverage` with partition projection on `day` from 2026-12-18; workgroup enforces its settings, 1 GB a query at most, results under `athena-results/`; lifecycle: `athena-results/` 7 days, and on staging `history/` 14 days in both buckets; the history Lambda
  may read `raw/signs/`, `raw/checks/`, `raw/closures-*/`, `raw/floods/`, `raw/weather/`, `cache/flood-areas/` and write only `history/` in the two buckets; the nightly one may not read raw signs; alarms `history-late` (no `HistoryHours` for 60 minutes, missing data
  breaches) and `history-nightly` (1 error).
- [ ] **Step 2: Implement.** The GitHub roles may invoke the two Lambdas on staging, for the smoke test; it runs both and checks that `days.json` reaches within 30 minutes and `areas.json` is new. Production's smoke test only reads `days.json`. `deploy-site.sh` leaves
  `problem-areas.html` out when `history` is off.
- [ ] **Step 3:** `npm run check`, `ALERT_EMAIL=test@example.com npm run synth`, commit `feat(infra): the history stack`.

### Task 9: The past as LiveState

**Files:** Create `web/src/replay.ts`; modify `web/src/link.ts`, `web/src/live.ts` (export `join`, `changes`, the shape checks), `web/src/main.ts`, `web/vite.config.ts`. Test: `test/web/replay.test.ts`, `test/web/link.test.ts`.

**Interfaces:** Produces:

```ts
export interface ReplaySource {
  seek(at: Date): void; play(): void; pause(): void; stop(): void; now(): Date; playing(): boolean;
}
export function startReplay(o: { base: string; at: Date; days: DaysFile;
  onState(s: LiveState, changed: Set<string>): void; onMoment(m: { at: Date; playing: boolean; loading: boolean; note: string | null }): void }): ReplaySource;
export function loadDays(base: string): Promise<DaysFile | null>; // null: no history here
// Link gains: at?: string (ISO minute, `2026-12-18T17:42Z`); keepAddress's options gain at(): string | undefined
```

- [ ] **Step 1: Failing tests, link:** `#at=2026-12-18T17:42Z&sign=...` both ways; `at=yesterday`, `at=2026-13-40T99:99Z` are left out.
- [ ] **Step 2: Failing tests, replay (fake timers and fetch):** seeks land on the newest picture at or before the moment; before the first gives the first with the note "The history starts on 18 December 2026 at 11:14"; in a gap, the nearest known moment with "Nothing is known from 17:20 to 17:40";
  after `last` gives `last`; hour 3 asked after hour 2 wins when hour 2 answers later; the next hour is fetched from minute 40 of play; play runs an hour in 3 seconds, stops at `last`, jumps over a gap; a missing hour file says "This hour could not be loaded" and keeps the picture;
  after a hidden tab comes back nothing has moved and no live file was asked for.
- [ ] **Step 3: Implement,** then in `main.ts` one `feed` (`{ now(): Date; stop(): void }`), live or replay: entering replay stops live, leaving it starts live again. In replay `now()` is the moment shown, `#age` says "Replay: Fri 18 Dec, 17:42", and `body[data-replay]` is set. Keep 3 hours in memory.
- [ ] **Step 4:** `npm run check`, commit `feat(page): the map at any past moment`.

### Task 10: The time bar

**Files:** Create `web/src/timebar.ts`; modify `web/index.html`, `web/src/page.css`, `web/src/main.ts`, `scripts/history.ts`, `tools/home-preview/compose.yml`. Test: `test/web/timebar.test.ts`, `test/scripts/history.test.ts`.

**Interfaces:** Produces `createTimeBar(el: HTMLElement, o: { days: DaysFile; onSeek(at: Date): void; onPlay(): void; onPause(): void; onLive(): void }): { show(m: { at: Date | null; playing: boolean; loading: boolean; note: string | null }): void; days(d: DaysFile): void }`.
`npm run history -- build <env> --from <ISO> --to <ISO>` makes replay, areas and week files in `.local/history/` with the code of Tasks 4 to 6, for the preview.

- [ ] **Step 1: Load `distinctive-frontend-design`.** Write the bar's plan into DESIGN.md (layouts for desktop and phone, states live, replay, loading, gap) before any CSS.
- [ ] **Step 2: Failing tests:** one bar is one UK day, with 23 and 25 hour days true to length; an input of type range with a step of 5 minutes and `aria-valuetext` "Fri 18 Dec, 17:42"; seeks are sent at most every 100 ms while dragging, and always the last one; day before and after stop
  at the first day and today; Space plays, but not while a button has the focus; without `days.json` nothing is shown.
- [ ] **Step 3: Implement.** Header: "Replay, not live" in place of the age's colours; the bar over the bottom of the map; on phones behind a clock button, above the sheet. Reduced motion changes nothing but the sheet. `keepAddress` writes `at`, replacing, never a new step in the browser's history.
- [ ] **Step 4: CHECKPOINT.** Build 2026-12-18 and 19 from production, home preview on the server, screenshots at 360, 768, 1440 and 1920, then Michael on his phone: the bar, the speed of play, whether it can be taken for live.
- [ ] **Step 5:** `npm run check`, commit `feat(page): a time bar to play a day back`.

### Task 11: The Problem areas page

**Files:** Create `web/problem-areas.html`, `web/src/areas.ts`; modify `web/vite.config.ts` (second input), `web/index.html` (nav), `web/src/page.css`. Test: `test/web/areas.test.ts`.

**Interfaces:** Produces `areaRows(f: AreasFile, road: string | null): AreaRow[]`, `gridCells(w: WeekFile, stretch: string): { day: number; hour: number; minutes: number | null; text: string }[]`, `readAreas`, `readWeek` (shape checks that throw, as in `live.ts`).

- [ ] **Step 1: Load the design skill;** page plan in DESIGN.md first.
- [ ] **Step 2: Failing tests:** 25 rows then "Show more"; "From 18 days of signs, since 18 December 2026" and "From 1 day of signs"; the early words under 28 days only; hours as "9 h 10 min", "a week" only when `perWeek`; a cell is minutes queued per known hour, null when nothing is known, text "Monday 17:00 to 18:00: queued 24
  minutes of the hour on average"; the road picker lists only roads with rows; `#stretch=` opens that grid, also for a stretch without a row ("No queues in this time"); "Replay the longest" links to `/#at=<longestStart>&stretch=<id>`, "See it on the map" to `/#stretch=<id>`.
- [ ] **Step 3: Implement.** A real `<table>` for the list and for the grid; hatching for not known; five shades of the trouble red, each measured on paper, day and night, and written into DESIGN.md. Files missing or bad: "Nothing to show yet. The figures are made every night." The header, footer, theme and credits as on the map.
- [ ] **Step 4: CHECKPOINT.** Screenshots at the four widths, then Michael, with real days on the home preview: the list, the grid on a phone, the words.
- [ ] **Step 5:** `npm run check`, commit `feat(page): where England's motorways queue most`.

### Task 12: "Busier than usual" in the stretch card

**Files:** Create `web/src/usual.ts`; modify `web/src/panel.ts` (`renderStretch` takes `usual?: { text: string | null; link: string }`), `web/src/main.ts`. Test: `test/web/usual.test.ts`, `test/web/panel.test.ts`.

**Interfaces:** Produces `usualLine(week: WeekFile, stretch: string, trouble: Trouble | null, now: Date): string | null`.

- [ ] **Step 1: Failing tests** with made-up weeks: queueing now, 1 of 5: "Busier than usual: queued on 1 of the last 5 Mondays at 17:00"; 3 of 6: "Usual for a Monday at 17:00: queued on 3 of the last 6"; not queueing, 4 of 6: "Quieter than usual: queued on 4 of the last 6 Mondays at 17:00"; not queueing, 3 of 6: null; 3 counted
  days: null; closed: null; slow counts as not queueing; a date in `notUsual`: null; a file 3 days and 1 minute old: null; a stretch not in the file that queues now: 0 of 5; 17:59 and 18:00 UK time use different hours, in summer too.
- [ ] **Step 2: Implement.** `week.json` loads with the first stretch card, once an hour at most; a failure shows no line. The link "When it usually queues" shows whenever there is history. In replay neither shows: "usual" is about now.
- [ ] **Step 3:** `npm run check`, commit `feat(page): say when a queue is unusual`.

### Task 13: Browser tests and speed

**Files:** Create `e2e/replay.spec.ts`, `e2e/areas.spec.ts`; modify `e2e/recording.ts`, `e2e/site.ts`, `e2e/speed.spec.ts`.

- [ ] **Step 1: Write** with a made-up day of three hours and a gap: drag changes the boards and bands; play moves on and pause holds; "Back to live" asks for `latest.json` again and clears `at`; a link with `at` and a stretch opens both; Back does not step through moments; the page never shows the live age in replay; a card opened in
  replay gives times as of then; no history: no bar, no Problem areas link, nothing the browser complains about; the areas page with list, grid, road picker, both links; axe on both pages, day and night; keyboard only, start to end.
- [ ] **Step 2: Speed:** play runs during the speed test within the limits of `e2e/speed-limit.ts`; a seek to an hour not loaded draws within 1 second.
- [ ] **Step 3:** `npm run e2e:container` green in all browsers, commit `test(e2e): replay and problem areas`.

### Task 14: Review, staging, production

- [ ] **Step 1:** `/code-review` of the whole branch by a fresh reviewer; fix what is real, write the rest down in a rulings file beside this plan.
- [ ] **Step 2:** Deploy `motorway-signs-github` by hand (the diff shows only the two new invoke rights). Merge to `master`; CI green, staging's smoke test with history.
- [ ] **Step 3: The SQL against the code.** `npm run history -- compare staging --day <a full day>`: Athena's sums and `sumsInCode` over the same rows are equal, number for number. Any difference stops the release.
- [ ] **Step 4: CHECKPOINT, Michael's word.** Production workflow; then `npm run history -- remake production --from 2026-12-18T11:00Z --to <now>` (calls the Lambda 6 hours at a time) and the nightly Lambda once by hand. Check `days.json`, no alarm, and the `compare` on production.
- [ ] **Step 5: Restore drill** on production: copy one finished day of `history/` aside, delete it, remake it, compare byte for byte. A row in RUNBOOK, Drills.
- [ ] **Step 6: Alarm drill** on staging: pause the history schedule for over an hour, `history-late` arrives by email, switch it on again, the all-clear arrives.
- [ ] **Step 7: Docs:** RUNBOOK (the history jobs, remaking after a rule change and raising `RULES`, the `history` switch and emptying `history/` in the site bucket when it goes off, the Launch step about showing history publicly), DESIGN.md, design log, README. Dated checks in the README: cost a week after production;
  2027-02-01, "Busier than usual" seen for real, and then the 40 mph rule.
- [ ] **Step 8: CHECKPOINT.** Michael on his phone, on https://signs.bromputers.co.uk: replay an evening, the Problem areas page. His yes closes stage 4.
