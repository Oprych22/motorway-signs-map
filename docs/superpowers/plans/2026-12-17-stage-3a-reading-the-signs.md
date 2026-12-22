# Stage 3a: reading the signs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Read what the lit signs mean (kinds of message, trouble per stretch, hold-ups and the ripple, speeds) in a
separate Lambda behind a queue, publish it as `live/traffic.json`, and draw it on the staging map; make the boards
in the list and the close-up much smaller.

**Architecture:** Pure functions in `src/traffic/` turn the live files (`live/latest.json` + the facts file) and the road
network into a `TrafficFile`. S3 sends events to EventBridge; a rule for `live/latest.json` feeds an SQS queue (dead-letter
queue after 3 tries); the reader Lambda reads the newest live files and writes `live/traffic.json`. The page polls it with
`latest.json`, draws red bands from a static stretches file, and adds the stretch card, the ripple and "biggest hold-ups now".

**Tech Stack:** TypeScript, Vitest, AWS CDK (SQS, EventBridge, Lambda Node 24 arm64, CloudWatch), MapLibre GL 6, Vite,
Playwright.

**Spec:** `docs/superpowers/specs/2026-12-17-stage-3a-reading-the-signs-design.md` (read it first; it wins over this plan
on what, this plan decides how).

## Global Constraints

- AWS eu-north-1 only; no Lambda@Edge; whole project under about GBP 10 a month; tags and 14-day logs as everywhere
  (`infra/lambda.ts`, `tagStack`).
- Everything new in AWS exists only for an environment with a site (`config.site`); production keeps it off until launch.
- Alert red #C8102E is the only trouble colour: solid = queue, dashed = slow, hatched = closed. Amber #FFB21E stays for
  the lights alone. No green, no "clear".
- Worst wins: closed, then queue, then slow.
- Every time shown says it was read from signs. The page never shows traffic as newer than it is: if `traffic.basedOn` is
  more than 5 minutes older than the signs on show, bands go grey-hatched and the status line says "Traffic last read at
  HH:MM" (UK time).
- Copy (sentence case): "No warnings on the signs here"; "Named on N signs across England"; "Show"; "Show the hold-up";
  "Biggest hold-ups now"; "This hold-up has cleared"; "Where this sign stands is not in our road map yet";
  "About N mph, from journey times at HH:MM".
- Links: `#stretch=<stretch id>` and `#holdup=<stretch id>`, beside the existing `map=` and `sign=`.
- Symbol codes like `[hca1]` are removed before reading a message.
- Boards stay at whole pixels a dot; nothing is cut.
- The National Highways key never appears in code, logs, commits or chat. Production signs stay off (`infra/config.ts`).
- Deviation from the spec, decided while planning: stretch lines ship as `data/stretches.json` (GeoJSON, simplified to
  10 m, about 99 KB gzipped, loaded after the map is drawn, like `data/junctions.json`) instead of a layer in the
  27 MB tiles, which are rebuilt by hand with Docker. The spec leaves how stretches are matched in the map to the builder.

## Review Focus

1. A message with a date or a time range ("M5 J1 18 DEC / DELAYS 5-8PM") is planned work, not trouble now: kind
   `information`, draws nothing, not a hold-up. Test in Task 1.
2. "CLOSED" about services or a slip road ("A2 COBHAM / SVCS CLOSED", "J5 EXIT CLOSED") must not paint the main road
   hatched. Test in Task 1.
3. A named run on the M25 ("M25 J7-J5") must take the short way round, not the long one; a run that exists in neither
   direction is unplaced, not guessed. Test in Task 2.
4. Replay alternates two pictures every minute and SQS can deliver late or twice: a reader must never overwrite
   `traffic.json` with an older `basedOn`. Test in Task 5.
5. A stretch id from an old link that no longer has trouble, or does not exist: `#holdup=` opens the stretch with "This
   hold-up has cleared"; an unknown id is ignored like a bad `sign=`. Test in Task 11.

---

### Task 1: Kinds of message

**Files:**
- Create: `src/traffic/types.ts`, `src/traffic/kinds.ts`
- Test: `test/traffic/kinds.test.ts`, `test/traffic/kinds-2026-12-15.txt` (written by the test on first run, then committed)

**Interfaces:**
- Produces (in `types.ts`):
  ```ts
  export type Kind = 'queue' | 'slow' | 'incident' | 'closed' | 'delay' | 'journeyTime' | 'roadworks' | 'weather' | 'information' | 'unread';
  export type Trouble = 'closed' | 'queue' | 'slow';
  /** As written on the sign: `M25 J7-J5` gives { road: 'M25', from: 'J7', to: 'J5' }. `A1M` is read as `A1(M)`. */
  export interface NamedRun { road: string; from: string; to: string }
  /** `J41 25 MINS` gives { to: 'J41', minutes: 25 }; `TO J65 GATESHEAD / 20 MILES / 21 MINS` adds miles: 20. */
  export interface JourneyTime { to: string; minutes: number; miles?: number }
  export interface Reading {
    kind: Kind;
    trouble: Trouble | null;
    named: NamedRun[];       // only runs between two junctions
    afterJunction: boolean;  // "AFTER JCT"
    onSlipRoad: boolean;     // "ON SLIP ROAD", slip or exit closed
    times: JourneyTime[];
  }
  ```
- Produces (in `kinds.ts`): `readMessage(lines: string[]): Reading`; `worst(a: Trouble | null, b: Trouble | null): Trouble | null`.

- [ ] **Step 1: Write the failing tests** in `test/traffic/kinds.test.ts`:
  - `readMessage(['QUEUE', 'CAUTION'])` → kind `queue`, trouble `queue`; same for `['Queue', 'ahead[hca1]']`.
  - `['QUEUE', 'AFTER JCT']` → `afterJunction: true`; `['QUEUE', 'ON SLIP ROAD']` → `onSlipRoad: true`, trouble `null`.
  - `['REPORT OF', 'OBSTRUCTION']` and `['STRANDED', 'VEHICLE-SLOW']` → kind `incident`, trouble `slow`.
  - `['M25 J7-J5', 'CONGESTION']` → kind `slow`, trouble `slow`, named `[{ road: 'M25', from: 'J7', to: 'J5' }]`.
  - `['A14 J55-J54', '15 MINS DELAY']` → kind `delay`, trouble `slow`, named A14 J55 to J54.
  - `['A14 J8-J3', 'closed']` → kind `closed`, trouble `closed`.
  - `['A2 COBHAM', 'SVCS CLOSED']` → kind `information`, trouble `null`.
  - `['M5 J1 18 DEC', 'DELAYS 5-8PM']` → kind `information`, trouble `null`, named `[]`.
  - `['M62 J11-J12', 'TECH REPAIRS', 'IN PROGRESS']` → kind `roadworks`, trouble `null`, named one run.
  - `['FOG', 'SLOW DOWN']` → kind `weather`, trouble `slow`.
  - `['SAFE TYRES', 'SAVE LIVES']`, `['DART CHARGE', 'PAY ONLINE']`, `['M6 TOLL CLEAR']` → `information`.
  - `['J41 25 MINS', 'J44 36 MINS', 'J49 57 MINS']` → kind `journeyTime`, times J41/25, J44/36, J49/57.
  - `['TO J65 GATESHEAD', '20 MILES', '21 MINS']` → times `[{ to: 'J65', minutes: 21, miles: 20 }]`.
  - `['J46 8 MINS', 'A1M 13 MINS']` → second time `to: 'A1(M)'`; `['TO M25', '4 MINS']` → `to: 'M25'`.
  - `['[hcd6]']` → kind `unread`.
  - `worst('slow', 'queue')` is `queue`; `worst('queue', 'closed')` is `closed`; `worst(null, 'slow')` is `slow`.
  - Capture test: every distinct lit message in `loadFixture()` (659) read once; the lines `kind | trouble | message`,
    sorted, must equal `test/traffic/kinds-2026-12-15.txt` (if the file is missing the test writes it and fails, so a human
    reads it before committing).

- [ ] **Step 2:** `npx vitest run test/traffic/kinds.test.ts` → FAIL (module not found).
- [ ] **Step 3:** Implement `readMessage` and `worst` in `src/traffic/kinds.ts`: upper-case, strip `\[\w+\]`, join lines
  with spaces, then ordered rules (dates and time ranges first → information; services/slip/exit closed → slip or
  information; closed; queue; congestion/delay/slow; incident words; journey times; roadworks words; weather words; known
  campaigns → information; anything else with a road and junctions is read by its words; else `unread`). Any message
  containing `SLOW DOWN` has trouble at least `slow`.
- [ ] **Step 4:** Run the test; read every line of the written `kinds-2026-12-15.txt`, fix rules where a kind is wrong,
  run again → PASS. Aim: under 5% `unread`.
- [ ] **Step 5:** `npm run check` → PASS. Commit `feat(traffic): read the kind of every sign message`.

### Task 2: Placing signs and named runs on the network

**Files:**
- Create: `src/traffic/roads.ts`
- Modify: `scripts/build-network.ts` (gaps file gets "Signs on no stretch (N)"), `data/network-gaps.md` (regenerated)
- Test: `test/traffic/roads.test.ts`

**Interfaces:**
- Consumes: `Network`, `Stretch` from `src/network/types.ts`; `parsePlace`, `isNamedAfter` from `src/network/place.ts`;
  `nearestOn`, `kmBetween` from `src/network/geo.ts`; `SignFacts` from `src/live/files.ts`.
- Produces:
  ```ts
  export function loadNetwork(file: string | URL): Network;               // gunzip + JSON.parse
  export interface RoadIndex {
    byId: Map<string, Stretch>;
    /** The sign's stretch and how far along it (km from its start); null when not on a stretch. */
    place(sign: Pick<SignFacts, 'place' | 'lat' | 'lon'>): { stretch: Stretch; km: number } | null;
    /** The next stretch on the same road and direction, or null. */
    after(id: string): Stretch | null;
    /** Stretches from junction `from` to junction `to` on `road`, in travel order; the shorter of the two directions; null if neither. */
    run(road: string, from: string, to: string): Stretch[] | null;
  }
  export function indexRoads(network: Network): RoadIndex;
  ```

- [ ] **Step 1: Write the failing tests** with the real `data/network.json.gz`:
  - `run('M25', 'J7', 'J5')` gives stretches all with direction `anti-clockwise`, first `from === 'J7'`, last `to === 'J5'`,
    and fewer than 5 of them (the short way round).
  - `run('M25', 'J5', 'J7')` gives `clockwise`.
  - `run('M6', 'J19', 'J16')` gives southbound, `J19` to `J16`.
  - `run('A14', 'J55', 'J54')` is `null` (not in the network); `run('M6', 'J999', 'J1')` is `null`.
  - `place()` for a capture sign whose place reads `M6 southbound between J19 and J18` returns that stretch and a `km`
    between 0 and its length; for a sign on an A road returns `null`.
  - `after(id)` of `M6/southbound/J19-J18` has `from === 'J18'` and the same road and direction.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement in `src/traffic/roads.ts`. Index stretches by `road/direction/from`; `run` walks `after()` from
  each direction's stretch starting at `from`, at most 60 steps, keeps the shorter by km. `km` along = sum of segment lengths
  to the nearest point on the line (`nearestOn`).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Add the count of capture signs on no stretch (by reason: not a motorway place, place not in network) to
  `scripts/build-network.ts`'s gaps output; run it as in `tools/roads/README.md` (the extract is in `~/.cache/signs-osm/`;
  if it is missing, compute the section with a small change that does not need the extract and say so in the commit).
  The test that the network and gaps file belong together must still pass.
- [ ] **Step 6:** `npm run check` → PASS. Commit `feat(traffic): place signs and named runs on the network`.

### Task 3: Trouble per stretch and hold-ups

**Files:**
- Create: `src/traffic/read.ts`
- Modify: `src/traffic/types.ts`
- Test: `test/traffic/read.test.ts`

**Interfaces:**
- Consumes: Task 1 `readMessage`, `worst`; Task 2 `RoadIndex`; `LatestFile`, `SignFacts` from `src/live/files.ts`.
- Produces (types):
  ```ts
  export interface StretchTraffic {
    id: string;
    trouble: Trouble | null;
    /** km from the stretch's start where the trouble begins; 0 when a named run covers it. */
    fromKm: number;
    here: string[];    // ids of signs standing on it that report trouble
    named: string[];   // ids of signs elsewhere naming it
    since: string | null; // earliest setAt of here + named
    speed?: { mph: number; at: string };
    other: string[];   // ids of signs on it with roadworks, weather or slip-road messages (card only)
  }
  export interface HoldUp { id: string; stretches: string[]; trouble: Trouble; naming: string[]; local: string[] }
  export interface TrafficFile {
    basedOn: string;   // latest.changedAt it was read from
    readAt: string;
    stretches: StretchTraffic[]; // only those with trouble, a speed or `other`
    holdUps: HoldUp[];           // most `naming` first
    unread: number;              // lit signs whose message is unread
    unplaced: number;            // lit signs with trouble whose place or named run is not in the network
  }
  ```
- Produces: `readTraffic(latest: LatestFile, facts: SignFacts[], roads: RoadIndex, readAt: Date): TrafficFile` (speeds
  are filled in by Task 4; here `speed` stays unset).

- [ ] **Step 1: Write the failing tests** with small hand-made `latest`/`facts` on real stretch ids, plus one on the capture:
  - One "QUEUE / CAUTION" sign on `M6/southbound/J19-J18` at km k → that stretch `trouble: 'queue'`, `fromKm ≈ k`,
    `here` has it; the northbound stretch is not in the output.
  - Same sign with "QUEUE / AFTER JCT" → trouble is on `after(M6/southbound/J19-J18)`, `fromKm: 0`.
  - "QUEUE / ON SLIP ROAD" → no trouble; sign id in `other`.
  - Two signs anywhere saying "M25 J7-J5 / CONGESTION" → every stretch of `run('M25','J7','J5')` has `trouble: 'slow'`,
    `fromKm: 0`, both ids in `named`; one hold-up with `naming.length === 2` and `id` = the first stretch's id.
  - Named "M25 J7-J6" and "M25 J6-J5" together → one hold-up covering both (touching runs merge).
  - A local queue sign on a stretch inside that hold-up → stretch trouble `queue` (worst wins), the sign in hold-up `local`.
  - "M62 J11-J12 / TECH REPAIRS" → no hold-up, no trouble; ids in `other` of those stretches.
  - "A14 J55-J54 / 15 MINS DELAY" → `unplaced` counts it, no hold-up.
  - `since` is the earliest `setAt` of contributing signs.
  - Capture: `readTraffic` on `test/fixtures` capture gives at least one hold-up with `naming.length >= 5`, `unread` under
    5% of lit signs, and output that is the same on two runs (sorted by id).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `readTraffic`: read each lit message once (cache by joined lines); local trouble applies from
  the sign's km forward (from 0 on the next stretch for `afterJunction`); named runs paint whole stretches; merge runs per
  road and direction when they share a stretch or one's last stretch `after()` is the other's first.
- [ ] **Step 4:** Run → PASS. `npm run check`. Commit `feat(traffic): trouble per stretch and hold-ups`.

### Task 4: Speeds from journey times

**Files:**
- Create: `src/traffic/speeds.ts`
- Modify: `src/traffic/read.ts` (call it, set `speed`, and `trouble` at least `slow` under 40 mph)
- Test: `test/traffic/speeds.test.ts`

**Interfaces:**
- Consumes: Task 1 `JourneyTime`; Task 2 `RoadIndex`.
- Produces:
  ```ts
  /** One part of the road a journey-time sign times: from km `fromKm` of `stretches[0]` to the end of the last. */
  export interface TimedPart { stretches: string[]; km: number; minutes: number; mph: number; at: string; sign: string }
  export function timedParts(sign: { id: string; setAt: string }, at: { stretch: Stretch; km: number }, times: JourneyTime[], roads: RoadIndex): TimedPart[];
  /** Per stretch, the shortest part covering it (newest `at` on a tie). */
  export function speedsByStretch(parts: TimedPart[]): Map<string, { mph: number; at: string }>;
  export const SLOW_MPH = 40;
  ```

- [ ] **Step 1: Write the failing tests:**
  - A sign on a stretch with `[J_a 10 MINS, J_b 25 MINS]` (two real consecutive targets on its road): two parts; the second
    part's minutes are 15 and its km is the sum of the stretches between `J_a` and `J_b`;
    `mph = km * 0.621371 / (minutes / 60)` rounded to whole mph.
  - `miles: 20` on the sign wins over the network distance for that part.
  - A target not reachable within 60 km, or `TO A1` where no stretch ends at a place named after `A1` → no part.
  - `speedsByStretch` keeps the shorter of two overlapping parts.
  - In `readTraffic`: a stretch whose speed is 30 mph gets trouble `slow` (`fromKm: 0`) unless it already has worse; 55 mph
    sets `speed` only.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS; `npm run check`.
- [ ] **Step 5:** Commit `feat(traffic): speeds from journey-time signs`.

### Task 5: The reader

**Files:**
- Create: `src/traffic/run.ts`, `src/handlers/traffic.ts`
- Modify: `src/metrics.ts` (an embedded-metric line for the reader, same namespace and environment dimension)
- Test: `test/traffic/run.test.ts`, `test/handlers/traffic.test.ts`

**Interfaces:**
- Consumes: Task 3 `readTraffic`, Task 2 `indexRoads`, `loadNetwork`.
- Produces:
  ```ts
  export interface LiveFiles {
    read(key: string): Promise<unknown | null>;  // null when missing
    write(key: string, body: unknown, cacheControl: string): Promise<void>;
  }
  export type ReaderOutcome = 'written' | 'same' | 'older';
  export async function runReader(d: { files: LiveFiles; roads: RoadIndex; now: () => Date; log(line: object): void }): Promise<{ outcome: ReaderOutcome; unread: number; unplaced: number }>;
  ```
  The handler is an SQS handler (`SQSHandler`): whatever the batch holds, it calls `runReader` once; an error throws so SQS
  retries. Network file: `path.join(process.env.LAMBDA_TASK_ROOT ?? '.', 'network.json.gz')`, loaded once per container.
  `traffic.json` is written with `Cache-Control: public, max-age=30`.

- [ ] **Step 1: Write the failing tests** (in-memory `LiveFiles`):
  - No `traffic.json` yet → `written`, body `basedOn === latest.changedAt`.
  - Same `changedAt` as the written file → `same`, nothing written.
  - `traffic.json` has a newer `basedOn` than `latest.changedAt` → `older`, nothing written.
  - The facts file named by `latest.signsFile` missing → throws (SQS retries, then the dead-letter queue).
  - Each distinct unread message is logged once per run with `{ unread: '<message>' }`.
  - Handler test with `aws-sdk-client-mock`: an SQS event of 3 records gives one GetObject for `live/latest.json` and at most
    one PutObject, to `live/traffic.json`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS; `npm run check`.
- [ ] **Step 5:** Commit `feat(traffic): the reader Lambda`.

### Task 6: Infrastructure

**Files:**
- Modify: `infra/config.ts` (`names`: `trafficReader: \`${PROJECT}-${env}-traffic\``, `trafficQueue: \`${PROJECT}-${env}-traffic\``,
  `trafficDeadLetters: \`${PROJECT}-${env}-traffic-dead\``), `infra/site-stack.ts` (bucket `eventBridgeEnabled: true`),
  `infra/pipeline-stack.ts` (all below, only when `siteBucket` is given), `infra/lambda.ts` (option `copyFiles: string[]`,
  copied into the bundle by an `afterBundling` hook)
- Test: `test/infra/traffic.test.ts`

**Interfaces:**
- Consumes: Task 5 handler `src/handlers/traffic.ts`; existing `alerts` topic and the alarm helper in `pipeline-stack.ts`.

- [ ] **Step 1: Write the failing CDK assertion tests** (staging synthesised; production synthesised without a site):
  - Staging has an `AWS::Events::Rule` with pattern `source: ['aws.s3']`, `detail-type: ['Object Created']`,
    `detail.bucket.name` = the site bucket, `detail.object.key: ['live/latest.json']`, target the queue.
  - The queue has a redrive policy to the dead-letter queue with `maxReceiveCount: 3`; visibility timeout 300 s; the
    dead-letter queue keeps messages 14 days. Both encrypted (SQS managed).
  - The reader has an SQS event source with `ReportBatchItemFailures` off, batch size 10, `MaximumConcurrency: 2`.
  - The reader's role may `s3:GetObject` on `live/latest.json` and `live/signs-*` and `s3:PutObject` on `live/traffic.json`
    only (no `live/*` write, no other bucket).
  - Two alarms to the alerts topic: dead-letter queue `ApproximateNumberOfMessagesVisible >= 1` over 5 minutes; reader
    `Errors >= 3` over 15 minutes. Actions follow the same switch as the site's other alarms.
  - Production (no site) has no queue, rule or reader.
  - The site bucket has EventBridge notifications on.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS;
  `ALERT_EMAIL=test@example.com npm run synth` lists the same stacks as before; `npm run check`.
- [ ] **Step 5:** Commit `feat(infra): traffic reader behind a queue, with alarms`.

### Task 7: Local files, the messages script, the smoke test

**Files:**
- Modify: `scripts/recorded-signs.ts` (write `traffic-0.json` and `traffic-1.json` beside `recording-0/1.json`),
  `tools/home-preview/replay.sh` and `nginx.conf` (swap `traffic.json` with `latest.json`; serve it, 30 s),
  `scripts/smoke.sh` (where there is a site: `live/traffic.json` exists and its `basedOn` is within 5 minutes of
  `latest.json`'s `changedAt`), `package.json` (`"messages": "tsx scripts/messages.ts"`)
- Create: `scripts/messages.ts`
- Test: `test/scripts/messages.test.ts` (the pure part)

**Interfaces:**
- Produces: `summariseMessages(latest: LatestFile): { kind: Kind; count: number; examples: string[] }[]` in
  `scripts/messages.ts`; CLI `npm run messages -- local` reads `.local/live/`, `npm run messages -- staging` reads the
  staging site bucket with the caller's AWS credentials. Prints count per kind, then every unread message with its count.

- [ ] **Step 1:** Failing test for `summariseMessages` on the capture: kinds sum to the lit count; `unread` examples are
  distinct. **Step 2:** FAIL. **Step 3:** Implement the four changes. **Step 4:** PASS; `npm run recorded-signs` writes
  both traffic files; `npm run messages -- local` prints. `npm run check`.
- [ ] **Step 5:** Commit `feat(traffic): local traffic files, messages script, smoke check`.

### Task 8: Smaller boards

**Files:**
- Modify: `web/src/list.ts` (one dot = 2 px at every width), `web/src/panel.ts` (`DOT = 3` and a ceiling, not a floor: at most
  3 px a dot), `web/src/page.css` (list column and close-up inset, both breakpoints), `DESIGN.md` (Layout)
- Test: `test/web/list.test.ts`, `test/web/panel.test.ts`

- [ ] **Step 1:** Failing tests: list boards are drawn at 2 canvas px a dot for an 18-character sign at any column width
  ≥ the new column; the close-up never draws more than 3 px a dot (times `devicePixelRatio`) even in a wide inset.
- [ ] **Step 2:** FAIL. **Step 3:** Implement; size the list column to fit an 18-character board at 2 px plus padding
  (about 17rem) and the inset to fit one at 3 px (about 24rem); the map gets the room. Phones: same dot sizes in the sheet.
- [ ] **Step 4:** PASS; `npm run check`; screenshots at 360, 768, 1280 and 1920 wide (`npm run dev:web`), compared with
  the stage 2 ones; nothing cut, boards still differ in width.
- [ ] **Step 5:** Commit `feat(web): much smaller boards in the list and the close-up`.

### Task 9: Bands on the map, and the checkpoint

**Files:**
- Create: `scripts/build-stretches.ts` (writes `data/stretches.json` from `data/network.json.gz`: one LineString per
  stretch, property `id`, simplified to 10 m, 5 decimals), `data/stretches.json`, `web/src/map/traffic.ts`
- Modify: `web/src/live.ts` (`LiveState` gains `changedAt` and `traffic: TrafficFile | null`; poll `traffic.json` in the
  same cycle; a bad or missing file keeps the last good one), `web/src/map/style.ts` (band layers under the sign layers,
  above the roads), `web/src/main.ts`, `DESIGN.md` (colour table: bands day/night with contrast), `test/network/` (a test that
  `stretches.json` has every network id)
- Test: `test/web/traffic.test.ts`

**Interfaces:**
- Consumes: Task 3 `TrafficFile`.
- Produces:
  ```ts
  export type Lines = Map<string, [lon: number, lat: number][]>;
  /** The part of a line from `km` to its end. */
  export function sliceFrom(line: [number, number][], km: number): [number, number][];
  /** One feature per stretch with trouble: properties { id, trouble, stale }. */
  export function bandFeatures(traffic: TrafficFile, lines: Lines, stale: boolean): FeatureCollection<LineString>;
  export const STALE_MS = 5 * 60_000;
  export function isStale(traffic: TrafficFile, changedAt: string): boolean;
  export function addBands(map: Map): void;           // source 'traffic', layers 'bands-queue', 'bands-slow', 'bands-closed', 'bands-stale'
  export function updateBands(map: Map, features: FeatureCollection<LineString>): void;
  ```
  Bands use `line-offset` to the left of travel (the side markers stand on), never over the road. `stretches.json` is
  loaded after the first map idle.

- [ ] **Step 1:** Failing tests: `sliceFrom` at 0 returns the line, at the length returns the last point twice, mid-way
  starts at an interpolated point; `bandFeatures` makes no feature for a stretch with `trouble: null`, marks `stale`
  features; `isStale` is true at 5 min 1 s and false at 5 min.
- [ ] **Step 2:** FAIL. **Step 3:** Implement; status line shows "Traffic last read at HH:MM" when stale.
- [ ] **Step 4:** PASS; `npm run check`.
- [ ] **Step 5: CHECKPOINT with Michael.** Start the home preview (`npm run home-preview`, :8121), add it to
  `~/code/site-monitor/sites.yaml` and `npm run sync:kuma`. Send him the link with a few widths and patterns to compare
  (a `?bands=` switch in the preview only, removed after). Record his choice in DESIGN.md (widths per zoom, dash and
  hatch sizes, day and night). Then stop the preview, remove its monitor entry and `sync:kuma`.
- [ ] **Step 6:** Commit `feat(web): trouble bands on the map`.

### Task 10: The stretch card and its link

**Files:**
- Modify: `web/src/panel.ts` (`renderStretch`), `web/src/link.ts` (`stretch`, `holdup` in `Link`), `web/src/main.ts`
  (tap on a band opens the card; `signAt` still wins when a marker is under the finger), `DESIGN.md`
- Test: `test/web/panel.test.ts`, `test/web/link.test.ts`

**Interfaces:**
- Produces: `stretchName(id: string): { road: string; direction: string; from: string; to: string } | null` (from the id
  `M25/anti-clockwise/J7-J5`; the page has no other stretch facts);
  `renderStretch(el: HTMLElement, id: string, traffic: StretchTraffic | null, holdUp: HoldUp | null, signs: Map<string, LiveSign>, checkedAt: string, now?: Date): void`;
  `Link` gains `stretch?: string; holdup?: string`; `readLink` accepts ids matching `^[A-Z0-9() ]+\/[a-z-]+\/[^/]+$` only.

- [ ] **Step 1:** Failing tests: card heading "M25 anti-clockwise, J7 to J5" (direction words as the signs write them); with queue: the red solid swatch, "4 signs here,
  named on 8 more, since 15:32"; boards of the `here` signs (at most 4, then "and N more"); speed line "About 23 mph, from
  journey times at 15:47"; with a hold-up: "Named on 66 signs across England" and a "Show" button; without trouble: "No
  warnings on the signs here" and the last check time. `readLink('#stretch=M25/anti-clockwise/J7-J5')` round-trips through
  `writeLink`; `#stretch=../x` is dropped.
- [ ] **Step 2:** FAIL. **Step 3:** Implement; the card uses the close-up's inset and behaviour (Back closes, focus moves to it).
- [ ] **Step 4:** PASS; `npm run check`. **Step 5:** Commit `feat(web): the stretch card`.

### Task 11: The ripple and biggest hold-ups

**Files:**
- Create: `web/src/map/ripple.ts`
- Modify: `web/src/list.ts` (`listFor` takes hold-ups), `web/src/panel.ts` ("Show the hold-up" on a sign naming one),
  `web/src/main.ts`, `web/src/link.ts`, `DESIGN.md`
- Test: `test/web/ripple.test.ts`, `test/web/list.test.ts`, `test/web/link.test.ts`

**Interfaces:**
- Produces:
  ```ts
  /** The hold-up a stretch id belongs to, or null. */
  export function holdUpOf(traffic: TrafficFile, stretchId: string): HoldUp | null;
  export function setRipple(map: Map, holdUp: HoldUp | null): void;  // fades other bands and signs, frames the ripple's signs, fits them in view
  ```

- [ ] **Step 1:** Failing tests: `holdUpOf` finds a hold-up by any of its stretches; `listFor` at zoom < 8 with hold-ups puts
  "Biggest hold-ups now" (at most 5, most naming signs first) before the newest messages; during a ripple the list holds
  the ripple's signs, nearest the hold-up first; `#holdup=` on a stretch not in any hold-up opens that stretch's card with
  "This hold-up has cleared"; an unknown stretch id is ignored.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. Escape, the close button and Back end the ripple; with reduced motion the
  fit happens without animation.
- [ ] **Step 4:** PASS; `npm run check`. **Step 5:** Commit `feat(web): the ripple and biggest hold-ups`.

### Task 12: Browser tests and speed

**Files:**
- Modify: `e2e/map.spec.ts` (or a new `e2e/traffic.spec.ts`), `e2e/recording.ts` (serve the traffic files), `e2e/speed.spec.ts`

- [ ] **Step 1:** Tests: bands appear for the recording (rendered features on `bands-*` > 0); a `#stretch=` link opens the card
  with the copy above; a `#holdup=` link fades the rest and Back ends it; a `traffic.json` with `basedOn` 6 minutes old shows
  "Traffic last read at"; axe finds nothing new; boards in the list measure 2 px a dot.
- [ ] **Step 2:** `npm run e2e:container` → PASS in all browsers.
- [ ] **Step 3:** Speed: `speed.spec.ts` with bands and a ripple on stays within `e2e/speed-limit.ts`.
- [ ] **Step 4:** Commit `test(e2e): traffic bands, stretch card, ripple`.

### Task 13: Ship to staging and close

- [ ] **Step 1:** Whole-branch review (`/code-review` or superpowers requesting-code-review); fix what it finds.
- [ ] **Step 2:** Merge to `master` (superpowers finishing-a-development-branch); CI deploys staging. Watch the run green
  end to end, including the smoke test's traffic check.
- [ ] **Step 3:** Alarm drill: `aws sqs send-message` one message straight to the staging dead-letter queue, see the alarm
  email arrive, purge the queue, see the alarm clear; record it in RUNBOOK, Drills. Check the reader's log shows `written`
  about once a minute (staging replay changes every minute).
- [ ] **Step 4:** `npm run messages -- staging` and read the unread list; note anything to fix later in README.
- [ ] **Step 5:** CHECKPOINT: Michael uses https://signs-staging.bromputers.co.uk on his phone: bands, a stretch, the ripple,
  smaller boards; `?measure` on wifi stays within stage 2's limits.
- [ ] **Step 6:** RUNBOOK (the reader, its queue and alarms, launch checklist gains "reader on with the site"), README (status,
  next step: stage 3b), DESIGN.md changelog, design log. Commit and push.
