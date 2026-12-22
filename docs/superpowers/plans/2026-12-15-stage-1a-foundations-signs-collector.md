# Stage 1a: Foundations and Signs Collector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A tested, monitored AWS pipeline that reads every motorway sign once a minute, keeps each changed snapshot and holds the current state, deployed to staging automatically and to production by hand, with production collection switched off.

**Architecture:** EventBridge Scheduler runs one Lambda a minute. It gets a snapshot from a source (National Highways in production, replayed captures in staging), parses and de-duplicates it, and if anything changed writes the raw snapshot to S3 and the changed signs to DynamoDB. CDK defines everything; GitHub Actions deploys through OIDC.

**Tech Stack:** TypeScript ~5.9.3, Node 24 (Lambda and CI), aws-cdk-lib ^2.273.0, aws-cdk ^2.1145.0, vitest ^5.0.3, AWS SDK v3, esbuild through `NodejsFunction`.

**Spec:** `docs/superpowers/specs/2026-12-14-motorway-signs-design.md` (sections 3, 5.1, 7, 9)

## Global Constraints

- Region eu-north-1 only. No Lambda@Edge, StackSets or cross-Region anything.
- Under about GBP 10 a month. No NAT gateway, VPC, RDS or OpenSearch. Log retention 14 days.
- Tag every resource `project=motorway-signs` and `env=staging|production`. Resource names: hyphens, never em dashes.
- Production collection stays OFF (schedule `DISABLED`) until National Highways has answered the history question and Michael says to switch it on.
- NH limit: 10 calls a minute per key. Signs use 5. Staging never calls NH.
- The NH key is only in `.env` (gitignored) and SSM SecureString `/motorway-signs/production/nh-api-key`. Never in code, logs, fixtures, CI or chat. Michael puts it there himself.
- Follow `~/code/bromputers-kit/templates/claude-md/aws.md`; load the `aws-cdk` skill before Tasks 5 to 8.
- Private GitHub repo `Oprych22/motorway-signs`, default branch `master`. Creating it and the first deploy each need Michael's go-ahead.

## Facts checked 2026-12-15

- Endpoint `https://api.data.nationalhighways.co.uk/dvms/v1.0/vms`, headers `Ocp-Apim-Subscription-Key` and `X-Response-MediaType: application/json`. The next page is an absolute URL in the `x-next` response header, absent on the last page.
- A snapshot is 5 pages, 4.6 MB, 0.23 MB gzipped. Even 400 changed snapshots a day is about 34 GB a year.
- 4,259 records are only 3,890 signs: 307 ids repeat with identical content, across pages too.
- Each record: `D2Payload.vmsControllerStatus[].vmsStatus[].vmsStatus`, one `vmsMessage`, details in `vmsStatusExtensionG`. `workingStatus` is `"working "` with a trailing space. 118 records have no size. Blank signs have no `vmsTextDisplay`.
- `publicationTime` changes on every call, so it must not count as a change.
- A real capture is in `~/.cache/signs-snapshots/2026-12-15T1455/` (`vms0.json` to `vms4.json`).
- The AWS project already has a GitHub OIDC provider (made by `~/code/recruiter-platform/infra/lib/github-oidc-stack.ts`). Import it, never create a second. The AWS session had expired when this was written, so confirm it exists.

## Changed while building (2026-12-15)

- Budget: CloudFormation has no budget resource in eu-north-1, so the budget stack uses a CDK custom
  resource that calls the Budgets API (Michael's choice). Credits are left out of the sum.
- Deploy roles: GitHub's subject for new repositories carries ids (`repo:Oprych22@6968690/motorway-signs@<id>:...`).
  `GITHUB.repoId` is set in `infra/config.ts`. The roles can also read their own
  stacks and schedule, for `smoke.sh`.
- The GitHub OIDC provider did not exist (the recruiter stack was never deployed), so `motorway-signs-github`
  creates it and retains it. The recruiter platform must pass its ARN as `githubOidcProviderArn`.
- A snapshot 2 to 20% short is believed only after 10 minutes: a lost last page is 5%. Unusable snapshots
  are kept under `raw/rejected/`.
- Metrics carry an `Environment` dimension. Staging raw copies expire after 14 days.

## Review Focus

1. NH returns a short list with status 200 (half the signs missing): reject it, do not mark signs as gone. Task 3.
2. A repeated sign changes between two page calls: keep the record with the later `timeLastSet`. Task 1.
3. The run dies after saving the raw snapshot but before finishing state: the next run must repair state. Task 4.
4. `x-next` points at another host or loops: stop, and never send the key there. Task 2.
5. Clocks change in March and October: the daytime staleness alarm follows UK time. Task 6.

## Out of scope, on purpose

- Change queue, dead-letter queue and `live/latest.json` (spec 5.1): nothing reads them yet. They arrive with their first reader in stages 2 and 3. The raw snapshots can rebuild every change.
- Other sources and the road network: plan 1b. Website: stage 2.
- Staging replaying production snapshots: added at switch-on. Until then staging cycles through saved captures.

## File map

| File | Responsibility |
|---|---|
| `src/signs/types.ts`, `parse.ts` | `Sign` type; NH JSON to de-duplicated signs |
| `src/signs/diff.ts` | Content hash and changed signs |
| `src/sources/nh.ts`, `replay.ts` | The two snapshot sources |
| `src/store/raw.ts`, `state.ts` | S3 and DynamoDB access |
| `src/collect.ts` | One collection run, no AWS types |
| `src/handlers/collect.ts`, `contract.ts` | Lambda entry points |
| `src/metrics.ts` | Metrics and UK daytime check |
| `infra/app.ts`, `infra/data-stack.ts`, `pipeline-stack.ts`, `github-stack.ts`, `budget-stack.ts` | CDK |
| `scripts/rebuild-state.ts` | Restore from raw |
| `.github/workflows/ci.yml`, `deploy-production.yml` | CI/CD |

---

### Task 1: Project setup and sign parser

**Files:** Create `package.json`, `tsconfig.json`, `vitest.config.ts`, `eslint.config.js`, `src/signs/types.ts`, `src/signs/parse.ts`, `test/fixtures/signs-2026-12-15.json.gz`, `test/fixtures/load.ts`, `test/signs/parse.test.ts`. Modify `.gitignore`.

**Interfaces, produces:**
```ts
interface Sign { id: string; road: string; direction: string; place: string; lat: number; lon: number;
  size: string | null; type: string; lines: string[]; setAt: string }
class ShapeError extends Error {}
function parsePages(pages: unknown[]): Sign[]      // sorted by id; throws ShapeError
function loadFixture(): unknown[]                  // the five pages
```

- [x] **Step 1:** Scaffold with scripts `test` (`vitest run`), `lint`, `typecheck` (`tsc --noEmit`), `synth` (`cdk synth`). Strict TypeScript. Ignore `node_modules`, `cdk.out`. Build the fixture as a gzipped JSON array of the five cached pages.
- [x] **Step 2: Write the failing tests**
```ts
const pages = loadFixture();
test('real capture gives 3890 unique signs', () => {
  const s = parsePages(pages);
  expect(s).toHaveLength(3890);
  expect(new Set(s.map(x => x.id)).size).toBe(3890);
  expect(s.filter(x => x.lines.some(l => l.trim()))).toHaveLength(1032);
});
test('reads one sign fully', () => {
  expect(parsePages(pages).find(x => x.id === 'M5/8444B')).toEqual({
    id: 'M5/8444B', road: 'M5', direction: 'northBound', place: 'M5 northbound between J19 and J18',
    lat: 51.480927, lon: -2.702307, size: '2x16 Characters', type: 'instructionOrMessage',
    lines: ['M48 HGVS', 'USE M49/M4'], setAt: '2026-12-15T06:01:16.16Z' });
});
test('blank sign has no lines; missing size is null', () => {
  const s = parsePages(pages);
  expect(s.find(x => x.id === 'M25/4084J')!.lines).toEqual([]);
  expect(s.some(x => x.size === null)).toBe(true);
});
test('repeat with a later setAt wins, whichever comes first', () => {
  const copy = structuredClone(pages) as any[];
  const rec = structuredClone(copy[0].D2Payload.vmsControllerStatus[0]);
  rec.vmsStatus[0].vmsStatus.vmsMessage[0].vmsMessage.timeLastSet = '2026-12-15T15:00:00.00Z';
  for (const order of [[...copy, wrap(rec)], [wrap(rec), ...copy]])
    expect(parsePages(order).find(x => x.id === 'M5/8444B')!.setAt).toBe('2026-12-15T15:00:00.00Z');
});
test('wrong shape throws ShapeError', () => {
  expect(() => parsePages([{ error: 'x' }])).toThrow(ShapeError);
});
```
`wrap(rec)` is a test helper returning `{ D2Payload: { vmsControllerStatus: [rec] } }`.
- [x] **Step 3:** Run `npx vitest run test/signs/parse.test.ts`. Expected: FAIL, module not found.
- [x] **Step 4:** Implement `parsePages`. A missing id, position, road, message or `timeLastSet` throws `ShapeError` naming the sign and field.
- [x] **Step 5:** Run `npm test && npm run lint && npm run typecheck`. Expected: all pass.
- [x] **Step 6:** Commit `feat: parse and de-duplicate sign snapshots`.

### Task 2: Snapshot sources

**Files:** Create `src/sources/nh.ts`, `src/sources/replay.ts`, `test/sources/nh.test.ts`, `test/sources/replay.test.ts`.

**Interfaces, produces:**
```ts
interface SnapshotSource { fetchPages(): Promise<unknown[]> }
function nhSource(o: { getKey: () => Promise<string>; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> }): SnapshotSource
function replaySource(o: { s3: S3Client; bucket: string; prefix: string; now?: () => Date }): SnapshotSource
```

- [x] **Step 1: Write the failing tests** with a fake `fetch`:
  - `follows x-next until it is absent`: three fake pages, result equals them in order.
  - `sends the key and media type headers` on every page.
  - `refuses x-next on another host`: rejects with `/unexpected host/`; fake fetch called exactly once.
  - `stops after 8 pages`: a looping `x-next` rejects with `/too many pages/`; 8 calls.
  - `retries 429, 5xx and network errors twice per snapshot in total`: 503 then 200 succeeds; three 503s reject; `sleep` called with 1000 then 3000.
  - `does not retry 401`: one call, and the error message does not contain the key.
  - `replay picks key number floor(epoch minutes) mod count`, keys sorted; no keys rejects with `/no captures/`.
- [x] **Step 2:** Run `npx vitest run test/sources`. Expected: FAIL, module not found.
- [x] **Step 3:** Implement both. 8 s timeout per call. Two retries a snapshot keeps the normal case at 7 calls, inside the limit of 10.
- [x] **Step 4:** Run the tests. Expected: PASS.
- [x] **Step 5:** Commit `feat: National Highways and replay snapshot sources`.

### Task 3: Change detection and the collection run

**Files:** Create `src/signs/diff.ts`, `src/collect.ts`, `test/signs/diff.test.ts`, `test/collect.test.ts`.

**Interfaces, consumes:** `Sign`, `parsePages`, `SnapshotSource`. **Produces:**
```ts
function contentHash(signs: Sign[]): string        // sha256 hex
function changedSigns(before: Map<string, Sign>, after: Sign[]): { put: Sign[]; removed: string[] }
interface StateMeta { hash: string; signCount: number; changedAt: string }
interface RawStore { save(at: Date, pages: unknown[]): Promise<string> }
interface StateStore { readMeta(): Promise<StateMeta | null>; readAll(): Promise<Map<string, Sign>>;
  apply(c: { put: Sign[]; removed: string[] }): Promise<void>; writeMeta(m: StateMeta): Promise<void> }
interface RunResult { outcome: 'changed' | 'unchanged'; signCount: number; changed: number; minutesSinceChange: number }
function collect(d: { source: SnapshotSource; raw: RawStore; state: StateStore; now: () => Date }): Promise<RunResult>
```

- [x] **Step 1: Write the failing tests** with in-memory stores:
  - `hash ignores publicationTime and input order`; `hash changes when one line changes`.
  - `changedSigns` finds one edited, one new and one removed sign, and nothing for equal input.
  - `first run`: saves raw once, puts 3890 signs, writes meta, outcome `changed`.
  - `same snapshot five minutes later`: no raw save, no `readAll`, outcome `unchanged`, `minutesSinceChange` 5.
  - `short snapshot`: with meta `signCount` 3890, 3000 signs rejects with `/too few signs/` and writes nothing; 3600 is accepted.
  - `crash repair`: `apply` throws on run one after the raw save; run two with the same snapshot applies all changes and then writes meta.
- [x] **Step 2:** Run `npx vitest run test/signs/diff.test.ts test/collect.test.ts`. Expected: FAIL.
- [x] **Step 3:** Implement. Order is fixed: parse, size guard (reject under 80% of the last count), compare hash, raw save, `readAll`, `apply`, and `writeMeta` last. Meta last is what makes a crash repair itself.
- [x] **Step 4:** Run the tests. Expected: PASS.
- [x] **Step 5:** Commit `feat: detect changes and run one collection`.

### Task 4: S3 and DynamoDB stores, Lambda handler

**Files:** Create `src/store/raw.ts`, `src/store/state.ts`, `src/metrics.ts`, `src/handlers/collect.ts`, `test/store/raw.test.ts`, `test/store/state.test.ts`, `test/metrics.test.ts`.

**Interfaces, consumes:** Task 2 sources, Task 3 interfaces. **Produces:**
```ts
function s3RawStore(s3: S3Client, bucket: string): RawStore
function dynamoStateStore(db: DynamoDBDocumentClient, table: string): StateStore
function isUkDaytime(at: Date): boolean            // 06:00 to 21:59 Europe/London
function metricLine(r: RunResult, at: Date): string // CloudWatch embedded metric JSON
const handler: () => Promise<RunResult>
```
Handler environment: `SOURCE` (`nh` or `replay`), `RAW_BUCKET`, `STATE_TABLE`, `NH_KEY_PARAM` (nh only), `REPLAY_PREFIX` (replay only).

- [x] **Step 1: Write the failing tests** with `aws-sdk-client-mock`:
  - Raw key for 2026-12-15T14:55Z is `raw/signs/2026/12/15/1455.json.gz`; the body gunzips to `{ fetchedAt, pages }`.
  - State: table key `pk`; signs at `SIGN#<id>`, meta at `META`. `readAll` follows pagination and leaves out `META`. `apply` writes in batches of 25 and retries `UnprocessedItems`; items still unprocessed after 5 tries throw.
  - `isUkDaytime`: `2026-07-01T05:30Z` true, `2026-12-15T05:30Z` false, `2026-07-01T21:30Z` false, `2026-12-15T21:30Z` true.
  - `metricLine`: namespace `MotorwaySigns`, metrics `SignCount`, `ChangedSigns`, `DaytimeStaleMinutes`; the last is 0 at night, otherwise `minutesSinceChange`.
- [x] **Step 2:** Run `npx vitest run test/store test/metrics.test.ts`. Expected: FAIL.
- [x] **Step 3:** Implement. The handler reads the key from SSM with decryption once per cold start, logs one metric line, and lets errors throw so the Lambda error alarm sees them.
- [x] **Step 4:** Run `npm test`. Expected: PASS.
- [x] **Step 5:** Commit `feat: AWS stores and collector handler`.

### Task 5: Data and budget stacks

**Files:** Create `cdk.json`, `infra/app.ts`, `infra/config.ts`, `infra/data-stack.ts`, `infra/budget-stack.ts`, `test/infra/data-stack.test.ts`, `test/infra/budget-stack.test.ts`.

**Interfaces, produces:**
```ts
interface EnvConfig { name: 'staging' | 'production'; source: 'nh' | 'replay'; scheduleEnabled: boolean }
const staging: EnvConfig      // replay, scheduleEnabled true
const production: EnvConfig   // nh, scheduleEnabled false
class DataStack extends Stack { readonly rawBucket: Bucket; readonly stateTable: Table }
```
Stacks: `motorway-signs-<env>-data`, `motorway-signs-<env>-pipeline`, `motorway-signs-budget`, `motorway-signs-github`. Alert address comes from environment variable `ALERT_EMAIL`; synth fails with a clear message without it.

- [x] **Step 1: Write the failing assertion tests:** bucket blocks all public access, enforces TLS, is versioned, is retained, moves `raw/` to Standard-IA after 30 days and expires old versions after 30; table is on-demand, has point-in-time recovery and is retained; every taggable resource has both tags; budget is 12 USD a month filtered to tag `project=motorway-signs`, emailing at 50%, 80% and 100% actual and 100% forecast.
- [x] **Step 2:** Run `npx vitest run test/infra`. Expected: FAIL.
- [x] **Step 3:** Implement the stacks and app.
- [x] **Step 4:** Run `npm test && ALERT_EMAIL=test@example.com npm run synth`. Expected: PASS, stacks listed.
- [x] **Step 5:** Commit `feat: storage and budget stacks`.

### Task 6: Pipeline stack, alarms and contract test

**Files:** Create `infra/pipeline-stack.ts`, `src/handlers/contract.ts`, `test/infra/pipeline-stack.test.ts`, `test/handlers/contract.test.ts`.

**Interfaces, consumes:** `DataStack`, `EnvConfig`, `nhSource`, `parsePages`. **Produces:** output `CollectorName`; `checkContract(source: SnapshotSource): Promise<{ signCount: number }>`.

- [x] **Step 1: Write the failing tests:**
  - Collector: Node 24, arm64, 1024 MB, timeout 50 s (under a minute, so runs never overlap), async retries 0, logs kept 14 days.
  - Schedule `rate(1 minute)`: staging `ENABLED`, production `DISABLED`; scheduler retries 0.
  - Collector policy: `s3:PutObject` on `raw/*` only; only its own table; `ssm:GetParameter` on the one key parameter in production and none in staging; staging may read only `seed/*`. No `*` resource.
  - Alarms to an SNS email topic: errors in 3 of 5 minutes; `DaytimeStaleMinutes` above 15; contract errors (production). Alarm actions are off when `scheduleEnabled` is false, except the contract alarm.
  - Contract Lambda in production only, daily at 03:00 Europe/London. `checkContract` passes on the fixture, and throws on a wrong shape or fewer than 3000 signs. It stores nothing.
- [x] **Step 2:** Run the two test files. Expected: FAIL.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Run `npm test` and synth. Expected: PASS.
- [x] **Step 5:** Commit `feat: collector schedule, alarms and nightly contract test`.

### Task 7: GitHub repo, CI and deploy roles

**Files:** Create `infra/github-stack.ts`, `test/infra/github-stack.test.ts`, `.github/workflows/ci.yml`, `.github/workflows/deploy-production.yml`, `scripts/smoke.sh`.

**Interfaces, produces:** roles `motorway-signs-deploy-staging` and `motorway-signs-deploy-production`; repo variables `STAGING_ROLE_ARN`, `PRODUCTION_ROLE_ARN`; repo secret `ALERT_EMAIL`; `scripts/smoke.sh <env>`.

- [x] **Step 1: Write the failing test:** the stack imports the existing OIDC provider and creates none; both roles trust only `repo:Oprych22/motorway-signs:ref:refs/heads/master` with audience `sts.amazonaws.com`; they may assume only the CDK bootstrap roles, invoke their own environment's collector and read their own environment's table.
- [x] **Step 2:** Run it (FAIL), implement the stack, run it again (PASS).
- [x] **Step 3:** `ci.yml`: on pull requests run lint, typecheck, tests and synth, with no AWS access. On push to `master` run the same, then `cdk diff` and deploy the two staging stacks, then `scripts/smoke.sh staging`.
- [x] **Step 4:** `deploy-production.yml`: `workflow_dispatch` only, from `master`; fails unless the latest `ci.yml` run for that commit succeeded; then checks, `cdk diff`, deploy, `scripts/smoke.sh production`. Pin actions to commit SHAs; use a concurrency group per environment.
- [x] **Step 5:** `smoke.sh staging` invokes the collector, and checks there is no function error, `signCount` is at least 3000 and `META` exists. `smoke.sh production` checks only that the stacks are complete and the schedule state matches `infra/config.ts`; it must not trigger a collection.
- [x] **Step 6:** Run `actionlint` and `shellcheck scripts/smoke.sh`. Expected: no findings. Commit `feat: CI, deploy workflows and least-privilege roles`.
- [x] **Step 7: ASK MICHAEL**, then `gh repo create Oprych22/motorway-signs --private --source . --push`. Expected: CI checks pass; the staging deploy fails, as no role exists yet.

### Task 8: First deploy

**Files:** Create `RUNBOOK.md`. Modify `README.md`, `CLAUDE.md`, `~/code/SERVICES.md`.

- [x] **Step 1: Michael does:** `! aws login`; confirm a spend limit in AWS Settings > Billing; regenerate the NH key in the developer portal and update `.env`; give the alert email address.
- [x] **Step 2:** Check, read-only: `aws sts get-caller-identity`, the OIDC provider exists, the `CDKToolkit` stack exists, the plan state is paid, and Lambda and Scheduler quotas are adequate. Stop and report if any is not as expected.
- [x] **Step 3: ASK MICHAEL**, showing `cdk diff`, then deploy `motorway-signs-github` and `motorway-signs-budget` from the laptop. Activate the `project` cost allocation tag (it can take a day to appear). Set the repo variables and secret.
- [x] **Step 4:** Re-run CI. Expected: staging deploys. Upload the 2026-12-15 capture plus an edited copy with 50 signs changed to staging `seed/`, so there is a change every minute. Run the smoke test again: PASS.
- [x] **Step 5:** Michael confirms the SNS email. Delete the staging seeds for 20 minutes and check that the error alarm email arrives; restore them and check that it clears.
- [x] **Step 6:** Michael stores the key himself in a terminal, using a hidden prompt so it stays out of shell history; `RUNBOOK.md` has the exact command. Run the production workflow. Expected: green, schedule `DISABLED`. Invoke the contract Lambda once: at least 3000 signs.
- [x] **Step 7:** Write `RUNBOOK.md`: deploy, roll back, rotate the key, what each alarm means, and how to switch collection on and off. Commit `docs: runbook and first deploy`.

### Task 9: Restore from raw, and prove it

**Files:** Create `scripts/rebuild-state.ts`, `test/scripts/rebuild-state.test.ts`. Modify `RUNBOOK.md`, `README.md`.

**Interfaces, consumes:** `parsePages`, `changedSigns`, `contentHash`, both stores. **Produces:** `rebuildState(o: { s3: S3Client; bucket: string; state: StateStore; at: Date }): Promise<{ key: string; signCount: number }>`.

- [x] **Step 1: Write the failing tests:** picks the newest raw key at or before `at`, going back over midnight; a wrong or extra sign in state is corrected or removed; meta is written last; no snapshot in the previous 7 days rejects with `/no snapshot/`.
- [x] **Step 2:** Run (FAIL), implement, run again (PASS). The command line needs `--bucket`, `--table` and `--at`, and prints the target and asks before writing.
- [x] **Step 3:** Do it for real on staging: pause the schedule, empty the staging table, rebuild, compare every sign with the raw snapshot, resume. Record date, duration and result in `RUNBOOK.md`.
- [ ] **Step 4:** After 7 days check the bill against GBP 10 a month and write it in the README. Commit `feat: rebuild state from raw snapshots`.

## Done when

- A push to `master` reaches staging without help; production deploys only by hand.
- Staging has run for 24 hours with no unexplained alarm, one alarm has been seen to fire and clear, and the restore has been done.
- Production is deployed with collection off, waiting on the National Highways answer.
