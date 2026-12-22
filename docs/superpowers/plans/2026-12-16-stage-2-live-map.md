# Stage 2: Live Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A password-protected staging website where every English motorway sign sits on a smooth, correct road map, lit ones readable as LED boards, updating by itself.

**Architecture:** The collector publishes two small JSON files to a new site bucket after each good run. A static page (TypeScript, Vite) behind CloudFront polls them and draws with MapLibre over one PMTiles file built by hand from OpenStreetMap. The site stack exists only where `site` is on: staging now, production at launch.

**Tech Stack:** As stage 1, plus `maplibre-gl` 6, `pmtiles` 4, `vite` 8, `@playwright/test`, `jsdom` (tests), `@fontsource/overpass`; tippecanoe (Debian trixie container) and Python `osmium`/`shapely` for tiles only.

**Spec:** `docs/superpowers/specs/2026-12-16-stage-2-live-map-design.md` (and, for what it adds to, `2026-12-14-motorway-signs-design.md`)

## Global Constraints

- Branch `stage-2-live-map`. A push to `master` deploys staging. Production is not touched: `site: false`, `scheduleEnabled: false`.
- eu-north-1 only; CloudFront's certificate is in us-east-1. No Lambda@Edge. Both tags on everything; hyphens, never em dashes, in names. Load the `aws-cdk` skill before Task 4.
- Recorded signs are never reachable without the password, except on the home network. Staging says "Recorded signs, not live" and "noindex".
- Nothing loads from third parties; no tracking. No secret in code, logs, fixtures or chat.
- Page code under 400 KB gzipped. No tile over 100 KB.
- Palette: paper #F3F0E6, sea #CFE2E8, motorway blue #1F4E9C, A-road green #2E7D4F, ink #1B1E24, sign face #111111, amber #FFB21E, alert red #C8102E; night version from `pal()` in `spikes/page-prototypes/index.html`. Overpass everywhere.
- Text on the page: "Powered by National Highways' Transport Data Feeds"; "© OpenStreetMap contributors" linked to https://www.openstreetmap.org/copyright; "Website built and run by Bromputers" linked to https://bromputers.co.uk.
- No menu entries or empty panels for later stages. The prototype is a reference for the look, not code to copy, except the font data.

## Decisions

- **Old `signs-<hash>.json` files are never deleted.** They are 65 KB and change rarely, so a clean-up rule would save nothing and could delete the one in use. This simplifies the spec's 30 days.
- **No site alarm in AWS.** A failed publish fails the collector, whose alarm exists; whether the page answers is the site monitor's job. So the site stack needs nothing from the pipeline stack, and the pipeline takes the site's bucket.
- **The page's files are uploaded with `aws s3 cp`, not CDK**, whose upload helper could delete the tiles and live files next to them.
- **Markers are offset using the road's true heading**, worked out when the tiles are built. Direction words alone would put a marker on the road wherever "northbound" runs east.
- **Age is counted on the server's clock** (the `Date` header), so a phone with a wrong clock is not told a lie.
- **Slow device:** the Pixel 9 Pro is high-end, so the Lenovo Tab M8 (TB-8505FS) is the second check, with a lower bar: 95% of frames within 50 ms and no crash.

## Review Focus

1. The open sign changes, goes blank or leaves the feed while being read: the panel follows, or says the sign is gone; it never closes by itself. Task 6.
2. `latest.json` names a signs file that fails to load: keep showing the last complete pair, try again at the next poll. Task 5.
3. Odd messages: longer than the board, more lines than the board, no size, unknown codes, `<` and `&` in the text. Shown whole and as text, never cut and never as HTML. Task 5.
4. A phone wakes after hours, or its clock is wrong: no "2 min ago" before a new check has succeeded. Task 5.
5. The connection drops while moving, or the graphics context is lost: loaded roads stay, and the map recovers without a reload. Task 7.

## File map

| File | Responsibility |
|---|---|
| `tools/tiles/` (`extract.py`, `land.py`, `bearings.py`, `build.sh`, `README.md`) | OpenStreetMap to one PMTiles file, map fonts, and sign headings |
| `data/tiles.json`, `data/bearings.json` | Name of the current tile file; heading of the road at each sign |
| `src/live/files.ts` | Shape and content of the live files; shared with the page |
| `src/live/publish.ts` | Writes them to S3 |
| `web/` (`index.html`, `vite.config.ts`, `tsconfig.json`, `public/fonts/`) | The page and its build |
| `web/src/live.ts`, `age.ts` | Polling, the current pair of files, age |
| `web/src/board.ts`, `font.ts` | Message to dots, dots to canvas |
| `web/src/map/style.ts`, `map/signs.ts` | Roads and labels; lights and markers |
| `web/src/list.ts`, `panel.ts`, `link.ts`, `main.ts` | List, chosen sign, address, wiring |
| `web/src/measure.ts` | Speed test, loaded only with `?measure` |
| `infra/site-stack.ts`, `infra/password.js` | Bucket, CloudFront, password function |
| `scripts/deploy-site.sh`, `scripts/upload-tiles.sh` | Page files, and tiles, to an environment |
| `test/web/*.test.ts`, `e2e/*.spec.ts` | Unit and browser tests |

---

### Task 1: Road tiles

**Files:** Create `tools/tiles/*`, `data/tiles.json`, `data/bearings.json`, `web/public/fonts/`, `test/fixtures/roads-birmingham.pmtiles`, `test/tiles.test.ts`

**Interfaces:**
- Produces: `data/tiles.json` `{ "file": "roads-<first 12 of sha256>.pmtiles", "osmDate": string, "bytes": number }`; `data/bearings.json` `{ [signId]: number }` (degrees of travel, 0 is north); layers `land` (`england: boolean`), `roads` (`k`: `motorway|trunk|primary`, `link: boolean`, `ref`), `junctions` (`ref`, `road`), `places` (`name`, `k`: `city|town`); map font "Overpass SemiBold" under `web/public/fonts/`.

- [ ] **Step 1: Failing test** `test/tiles.test.ts`, reading the Birmingham file with `pmtiles` and decoding with `@mapbox/vector-tile` (dev dependency):
  - header: zoom 4 to 13, gzip tiles; layer names are exactly the four above
  - the zoom 13 tiles around Spaghetti Junction (52.5107, -1.8650) hold `k: 'motorway'` with `link: true` and `link: false`, and a junction with ref `6`
  - no tile over 100 * 1024 bytes
  - `data/bearings.json` has a heading for at least 95% of the signs in the capture, all in 0 to 360
- [ ] **Step 2:** `npx vitest run test/tiles.test.ts` fails: file missing.
- [ ] **Step 3: `extract.py`** writes GeoJSON lines from `~/.cache/signs-osm/england.osm.pbf`: `highway` motorway, trunk, primary and their `_link`; numbered `motorway_junction` nodes; `place` city and town. Trunk with `(M)` in its ref counts as motorway (rule in `tools/roads/extract.py`). Geometry is never thinned here. First zoom: motorway 4, trunk 6, primary 8, links 10, junctions 9, cities 5, towns 9. Starting point: the trial took 44 s with `osmium.FileProcessor`.
- [ ] **Step 4: `land.py`** makes the `land` layer from OpenStreetMap land polygons (osmdata.openstreetmap.de, downloaded by hand, ODbL) cut to Great Britain and Ireland, with England marked using boundary relation 58447. Same source as the roads, so the coast fits when zoomed in.
- [ ] **Step 5: `bearings.py`**: for each sign, the heading of the nearest one-way segment with the same road number, within 200 m, whose heading is within 100 degrees of the direction word where the word is a compass one. No match: leave it out.
- [ ] **Step 6: `build.sh [--bbox w,s,e,n] <out dir>`** runs tippecanoe 2.53.0 in `debian:trixie` pinned by digest, zoom 4 to 13, then names the file by its hash and writes `data/tiles.json` (not with `--bbox`). Join ways with the same attributes and thin per zoom until no tile is over 100 KB; the trial's worst were 239 KB at zoom 8 and 196 KB at zoom 6. It prints the largest tile per zoom and fails over the limit.
- [ ] **Step 7:** Make the map font files for characters 0 to 511 from the Overpass SemiBold TTF (SIL OFL; keep the licence beside them).
- [ ] **Step 8:** Build all of England and the Birmingham cut (under 2 MB). Run the test: passes. Write `tools/tiles/README.md`: downloads, commands, time taken, licences.
- [ ] **Step 9:** Commit: `feat: road tiles from the full OpenStreetMap extract`

### Task 2: The map, and the speed check on real devices

**Files:** Create `DESIGN.md`, `web/index.html`, `web/vite.config.ts`, `web/tsconfig.json`, `web/src/main.ts`, `web/src/map/style.ts`, `web/src/map/signs.ts`, `web/src/measure.ts`, `test/web/signs.test.ts`; modify `package.json`, `eslint.config.js`

**Interfaces:**
- Consumes: Task 1's layers and files.
- Produces: `mapStyle(theme: 'day' | 'night', tilesUrl: string): StyleSpecification`; `signFeatures(signs: MapSign[], bearings: Record<string, number>): FeatureCollection` with `MapSign = { id: string; lat: number; lon: number; lit: boolean }`; `addSigns(map, features)` and `updateSigns(map, features)`; scripts `npm run build:web` (to `web/dist`) and `npm run dev:web`; `npm run check` also type-checks `web/`.

- [ ] **Step 1:** Write `DESIGN.md` from `~/code/bromputers-kit/templates/DESIGN.md`, using spec section 5, the constraints above and the 2026-12-14 design log entry. Measure contrast for both versions; all text at least 4.5:1.
- [ ] **Step 2: Failing tests** `test/web/signs.test.ts`:
  - a sign with heading 0 gets `side: 270` (its marker goes to the left of travel), heading 90 gets `side: 0`
  - a sign without a heading still has a feature, with `side: null`
  - lit signs sort before blank ones
- [ ] **Step 3:** Implement `signFeatures`, then `mapStyle` (roads with white casing, slip roads, road numbers, black junction boxes, places; land outside England plain) and the sign layers: to zoom 8 amber lights in black housings that hide rather than touch; above it markers offset 14 px to `side`, blank ones dark. Zoom limits 4.5 to 17, no rotation or tilt, `fadeDuration: 0`.
- [ ] **Step 4: `measure.ts`**: with `?measure`, flies a fixed route (England, M25, Birmingham, then back, with drags), records every frame gap and the time from each stop to the map's `idle`, and shows on screen: 95th percentile frame, worst frame, share over 20 ms, worst time to detail, screen size and pixel ratio.
- [ ] **Step 5:** `npm run check` and `npm run build:web` pass; gzipped code under 400 KB. Screenshot with `shot` at 390, 1440 and 1920, day and night; compare with DESIGN.md and fix.
- [ ] **Step 6:** Roads: compare with openstreetmap.org at Spaghetti Junction, M25/M1, M6/M62, Almondsbury and the Dartford Crossing. No gaps, angular bends or missing slip roads. Keep the five pictures for Michael.
- [ ] **Step 7:** Serve `web/dist` on the server for the home network only, with the signs from the saved capture. Load `service-ops` and read `~/code/SERVICES.md` before taking a port; it is temporary and stops in Task 8. Byte-range requests must work (check for a 206).
- [x] **Step 8: CHECKPOINT, Michael:** opens it with `?measure` on the Pixel 9 Pro over wifi and on the Lenovo tablet, and zooms around. Pass: Pixel 95% of frames within 20 ms and detail within 500 ms; tablet within 50 ms. Write the numbers in the README. If the Pixel fails, stop and fix before any later task.
- [ ] **Step 9:** Commit: `feat: road map with sign lights, speed measured`

### Task 3: Live files from the collector

**Files:** Create `src/live/files.ts`, `src/live/publish.ts`, `test/live/files.test.ts`, `test/live/publish.test.ts`; modify `src/collect.ts`, `src/handlers/collect.ts`, `test/collect.test.ts`, `test/handlers/collect.test.ts`, `test/fixtures/stores.ts`

**Interfaces:**
- Produces:
```ts
export interface LatestFile {
  checkedAt: string; changedAt: string; recorded: boolean;
  /** e.g. `signs-1a2b3c4d5e6f.json`, next to this file. */
  signsFile: string;
  lit: { id: string; type: string; lines: string[]; setAt: string }[];
}
export type SignFacts = Pick<Sign, 'id' | 'road' | 'direction' | 'place' | 'lat' | 'lon' | 'size'>;
export function liveFiles(signs: Sign[], at: { checkedAt: string; changedAt: string; recorded: boolean }):
  { latest: LatestFile; facts: SignFacts[] };
// src/collect.ts
export interface LivePublisher { publish(signs: Sign[], at: { checkedAt: string; changedAt: string }): Promise<void> }
// collect(d) gains `live?: LivePublisher`
// src/live/publish.ts
export function s3LivePublisher(s3: S3Client, bucket: string, recorded: boolean): LivePublisher;
```
- Environment variable `SITE_BUCKET`, optional: without it nothing is published.

- [ ] **Step 1: Failing tests, files:** the capture gives 3,890 facts and 1,032 lit; the same signs in another order give the same `signsFile`; a changed message keeps it, a moved sign changes it; `latest` gzipped is under 20,000 bytes.
- [ ] **Step 2: Failing tests, publish:** the first publish writes `live/<signsFile>` (`public, max-age=31536000, immutable`) and then `live/latest.json` (`public, max-age=30`), both `application/json`; the next with the same facts writes only `latest.json`; if the facts write fails, `latest.json` is not written and the next call tries both again.
- [ ] **Step 3: Failing tests, collect:** publishes on `changed` (after the state is written, `changedAt` = now) and on `unchanged` (`changedAt` from the stored meta); a refused snapshot publishes nothing; a failed publish fails the run, and the next run, then unchanged, publishes. Handler: no `SITE_BUCKET`, no write under `live/`.
- [ ] **Step 4:** Run them: they fail. Implement; the publisher remembers the last facts file it wrote in memory, so a new Lambda simply writes it again.
- [ ] **Step 5:** `npm run check` passes. Commit: `feat: collector publishes live files`

### Task 4: Site stack, password and deploy wiring

**Files:** Create `infra/site-stack.ts`, `infra/password.js`, `scripts/deploy-site.sh`, `scripts/upload-tiles.sh`, `test/infra/site-stack.test.ts`, `test/infra/password.test.ts`; modify `infra/config.ts`, `app.ts`, `pipeline-stack.ts`, `github-stack.ts`, both workflows, `scripts/smoke.sh` and their tests

**Interfaces:**
- Consumes: `SITE_BUCKET` (Task 3), `data/tiles.json` (Task 1).
- Produces: `EnvConfig.site: { domain: string; certificateArn: string; password: boolean } | null` (production `null`); `names(env).siteStack` and `.siteBucket` (`motorway-signs-<env>-site-<account>`); `stacksOf(config): string[]` in deploy order; stack outputs `SiteUrl`, `DistributionDomain`, `KeyValueStoreArn`.

- [ ] **Step 1: Failing tests, stack:**
  - bucket: all public access blocked, SSL only, versioned, retained; readable only by this distribution through origin access control
  - HTTPS redirect, TLS 1.2 at least, HTTP/2 and 3, price class 100, domain and certificate from config
  - `/tiles/*` has compression off; `/live/*` and the rest have it on; all use cache headers from S3
  - headers: HSTS, nosniff, `Referrer-Policy`, `frame-ancestors 'none'`, and a content policy with `default-src 'self'` and no outside host; `X-Robots-Tag: noindex` when `password`
  - with `password`, **every** behaviour has the password function on viewer request; production makes no site stack, and its collector has no `SITE_BUCKET`
  - the collector may `s3:PutObject` on `live/*` of the site bucket and nothing more there
- [ ] **Step 2: Failing tests, password function** (run with a fake key value store): right header passes the request on; wrong, missing, or no stored value gives 401 with `WWW-Authenticate: Basic`. The store holds the whole expected header under `auth`.
- [ ] **Step 3: Failing tests, wiring:** `stacksOf(staging)` is data, site, pipeline, sources; `stacksOf(production)` has no site. Both workflows and the smoke test read their stacks from it. The staging deploy role may list the site bucket and write to it except `live/*`; production gets nothing for a site.
- [ ] **Step 4:** Implement. `deploy-site.sh <env>` uploads hashed assets first (one year, immutable) and `index.html` last (60 s), deletes nothing. `upload-tiles.sh <env>` uploads the file named in `data/tiles.json` to `tiles/` (one year, immutable) after checking its hash. The smoke test checks that the tile file is there, that the site answers 401 without a password, and that `latest.json` with it is under 3 minutes old.
- [ ] **Step 5:** `npm run check` and `npm run synth` pass. Nothing is deployed in this task. Commit: `feat: site stack with password, kept off in production`

### Task 5: Boards, list and live updates

**Files:** Create `web/src/font.ts`, `board.ts`, `list.ts`, `live.ts`, `age.ts` and `test/web/{board,list,live,age}.test.ts`; modify `web/src/main.ts`, `web/index.html`

**Interfaces:**
- Consumes: `LatestFile`, `SignFacts` (Task 3); `updateSigns` (Task 2).
- Produces:
```ts
export interface LiveSign extends SignFacts { lit: boolean; type: string | null; lines: string[]; setAt: string | null }
export interface LiveState { signs: Map<string, LiveSign>; checkedAt: string; recorded: boolean }
export function startLive(o: { base: string; onState(s: LiveState, changed: Set<string>): void; onAge(a: Age): void }): { stop(): void };
export function ageOf(checkedAt: string | null, serverNow: number, online: boolean): Age; // { text: string; state: 'fresh' | 'late' | 'offline' | 'none' }
export function boardDots(lines: string[], size: string | null): { cols: number; rows: number; lit: [x: number, y: number][] };
export function drawBoard(canvas: HTMLCanvasElement, dots: ReturnType<typeof boardDots>, dotPx: number): void;
export function boardText(lines: string[]): string; // what a screen reader hears
export function listFor(signs: LiveSign[], view: { zoom: number; contains(s: LiveSign): boolean; centre: [lat: number, lon: number] }): { heading: string; signs: LiveSign[]; more: boolean };
```

- [ ] **Step 1: Failing tests, board:** font data is the 95 public-domain X11 6x10 characters from the prototype; `4x15` gives 4 rows and 15 columns; a null size or a message bigger than its size grows the board to fit, with nothing cut; `[hca1]` and an unknown `[zz9]` take one cell, drawn as the triangle, and read as "symbol"; an unknown character draws `?`; a board's text goes in as text (`<b>` and `&` stay as typed).
- [ ] **Step 2: Failing tests, list:** below zoom 8: the count of lit signs, then the 20 newest by `setAt` whose type is not `travelTime`. From zoom 8: lit signs in view, nearest the centre first, 50 at most, `more` true beyond that. Nothing lit in view: the heading says so and suggests zooming out.
- [ ] **Step 3: Failing tests, live and age** (fake timers and `fetch`): polls every 30 s while visible, not while hidden, at once on return; `changed` holds exactly the signs that were lit, went dark or changed; the facts file is fetched only when its name changes; if it fails, the old state stays and the next poll tries again; invalid JSON is the same as a failure. Age: 2 minutes gives "Updated 2 min ago"; over 5 minutes is `late` with "These signs may be out of date"; offline keeps the signs; hours asleep gives `late` at once; a device clock three hours wrong changes nothing.
- [ ] **Step 4:** Run: they fail. Implement, then the page: side list on desktop, a sheet that drags on phones, age in the header, "Recorded signs, not live" when `recorded`, attribution and credit, theme switch, "signs cover England only".
- [ ] **Step 5:** Changed boards in view go blank for 300 ms, then show the new message; with reduced motion they swap at once. Look at the change on the local page.
- [ ] **Step 6:** `npm run check` passes; screenshots at 390, 1440 and 1920, day and night, compared with DESIGN.md. Commit: `feat: LED boards, list and live updates`

### Task 6: Pick a sign, and links

**Files:** Create `web/src/panel.ts`, `web/src/link.ts`, `test/web/{panel,link}.test.ts`; modify `web/src/main.ts`, `web/src/map/signs.ts`

**Interfaces:**
- Consumes: Task 5's types and functions.
- Produces: `readLink(hash: string): { view?: { zoom: number; lat: number; lon: number }; sign?: string }`; `writeLink(l): string`, as `#map=12.5/52.5107/-1.8650&sign=M6%2F1234A`; `setAtText(setAt: string, now: Date): string`; `renderPanel(el: HTMLElement, sign: LiveSign | 'missing'): void`.

- [ ] **Step 1: Failing tests, link:** writes and reads back ids with `/`; nonsense, or coordinates outside Great Britain, give an empty result and the England view.
- [ ] **Step 2: Failing tests, panel:** UK time in summer and winter ("Set at 15:47", and "Set at 15:47 on 3 September" when not today); a blank sign says "This sign is blank" with no time; an unknown id says "This sign is no longer in the feed"; when the open sign changes, blanks or leaves, the panel follows and stays open.
- [ ] **Step 3:** Implement: board on a gantry, road, direction and place. Moving the map replaces the address; picking a sign adds one step, so Back closes it. Hover card on devices that hover. Focus goes to the panel on opening and back to where it was on closing; Escape closes. Touch targets at least 44 px.
- [ ] **Step 4:** `npm run check` passes, screenshots as before. Commit: `feat: sign close-up and shareable links`

### Task 7: Browser tests, and the hard cases

**Files:** Create `playwright.config.ts`, `e2e/map.spec.ts`, `e2e/trouble.spec.ts`, `e2e/speed.spec.ts`; modify `.github/workflows/ci.yml`, `package.json`, `web/src/*` as the tests require

**Interfaces:** Consumes the whole page. Produces `npm run e2e` (local build, Birmingham tiles, saved live files) and `SITE_URL=... SITE_PASSWORD=... npm run e2e -- --grep @deployed`.

- [ ] **Step 1: `map.spec.ts`**, Chromium and WebKit, 390x844 and 1440x900: map drawn; list shows boards; picking one opens the panel and Back closes it; a shared link opens the same sign; a new `latest.json` changes a board without a reload; the whole page works by keyboard; no sideways scroll at 320. Mark the ones that also suit the real site `@deployed`.
- [ ] **Step 2: `trouble.spec.ts`:** WebGL unavailable gives a message and a working list; tiles failing then returning fills in the roads without a reload; losing and restoring the graphics context redraws the signs; `latest.json` failing from the start gives a plain message, not an empty map. An accessibility scan (`@axe-core/playwright`) finds nothing serious, day or night.
- [ ] **Step 3: `speed.spec.ts`**, Chromium with the processor slowed 4 times, runs `?measure` three times and takes the middle result. CI machines have no graphics chip, so set the limit at 1.5 times the first measurement in CI and write down that it only catches getting worse.
- [ ] **Step 4:** Run; fix what fails in the page, not in the tests.
- [ ] **Step 5:** CI: a `browser` job beside `check`, and after the staging smoke test the `@deployed` tests with the `STAGING_SITE_PASSWORD` secret. `deploy-staging` needs both jobs; production already refuses a commit whose CI is not green.
- [ ] **Step 6:** Commit: `test: browser tests and speed guard`

### Task 8: Live on staging

Steps 2 to 5 change AWS, DNS and GitHub. Tell Michael what each does and why before running it.

- [x] **Step 1:** Whole-branch review (`superpowers:requesting-code-review`); fix what is real.
- [x] **Step 2:** Certificate for `signs-staging.bromputers.co.uk` in us-east-1 by command; its check record in Cloudflare (DNS only). Put the ARN in `infra/config.ts`.
- [x] **Step 3:** Deploy the GitHub roles by hand, then the staging site stack by hand. Michael picks the password and types it into a script that stores it in the key value store and as the GitHub secret, without showing it. Upload the tiles. Order matters: CI's smoke test needs all of these.
- [x] **Step 4:** Cloudflare record `signs-staging` to the distribution, proxy off.
- [x] **Step 5:** Ask Michael to merge, then push `master` and watch CI to green. Check from outside: no password gives 401 for the page, `/live/latest.json` and the tiles alike; with it, all work and tiles answer 206.
- [x] **Step 6:** Site monitor entry (expects 401), `npm run sync:kuma`, `npm run check:cloud`. Stop the temporary home network page and tidy `SERVICES.md`.
- [x] **Step 7:** RUNBOOK: tiles, password, certificate, rolling back the page, and launch. Launch is: NH has answered and Michael says so; set `production.site` and the collection switch; widen the production role; certificate, tiles and DNS; site health 9 of 9 and AI readiness; public name; site monitor. README: status, speed results, next step. Design log entry updated.
- [x] **Step 8: CHECKPOINT, Michael** uses the staging site on his phone and says whether it feels right. Run `?measure` there on wifi (500 ms) and on 4G (1.5 s; something readable within 2.5 s on first load). Put "check the added cost, under 1 USD a month" in the README, one week on.
