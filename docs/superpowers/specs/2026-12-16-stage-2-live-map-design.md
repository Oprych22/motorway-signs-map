# Stage 2: the live map (design)

Status: APPROVED by Michael 2026-12-16, with the plan `../plans/2026-12-16-stage-2-live-map.md`.
Adds to `2026-12-14-motorway-signs-design.md` (goal G1, sections 5.8, 6, 7, 9). Where they differ on stage 2, this one wins.
"My call" marks a choice Claude made; Michael can overrule any of them.

## 1. Intent and why

The first version that can be opened in a browser: a map of England with every electronic motorway sign, lit ones drawn as
the real amber LED boards, moving as the signs change. A stranger should think "wow". The wow is the live map and the
boards, so smoothness and correct roads matter as much as features. Michael on the prototype: it is not responsive,
zooming in "should be very quick to load", and "roads don't look correct". Both are fixed here by design.

**Where it runs (Michael, 2026-12-16): built and finished on staging; production launches when National Highways (NH) has
replied and he says so.** The email to NH is his to trigger and is not part of this stage. Not picked: launching early
with live signs and no stored history; launching early with a recording.

## 2. Goals, non-goals, anti-goals

Goals:
- G1 Every sign on a correct road map, with lit signs readable as LED boards, updating without a reload.
- G2 Smooth: about 60 frames a second while zooming and dragging, and detail within half a second of stopping (section 7).
- G3 Works as well on a phone as on a desktop, by touch and by keyboard.
- G4 Honest about age: the page always says when the signs were last checked, and says plainly when that is too long ago.
- G5 Launch is a switch, not a project: what production needs is built, tested and written in the RUNBOOK.

Non-goals (later stages): traffic colours, the ripple, speeds and current issues (stage 3, with closures and weather on the
map); history and replay (4); forecasts (5); accounts. No menu entries or empty panels for them.

Anti-goals: boards or markers covering the roads; lights that blur into a blob at country zoom; recorded signs reachable
by the public; a recording that looks live; downloading all of England to look at one junction.

## 3. Constraints

- AWS eu-north-1 only; CloudFront and its certificate (us-east-1) are the allowed exception. No Lambda@Edge. Whole project
  under about GBP 10 a month.
- Staging replays two saved captures, so about 50 signs alternate every minute. Enough to show boards changing.
- Measured 2026-12-16 on the saved capture: 3,890 signs, 1,032 lit. Lit signs as JSON 119 KB, 16 KB gzipped. Fixed facts of all signs
  608 KB, 65 KB gzipped. 114 signs have no size. Longest line 18 characters. Sizes: 4x15, 2x12, 2x16, 3x18 and 19 odd ones.
- Trial tiles the same day, from the full OpenStreetMap extract (motorway, trunk, primary and their slip roads, zoom 4 to 13):
  44 s to extract, 14 s to build, 20 MB in all. Largest tiles 196 KB (zoom 6) and 239 KB (zoom 8): too heavy, thin them.
- Codes such as `[hca1]` (about 60 uses in the capture) are symbols whose meaning is unknown.
- Attribution on the page: "Powered by National Highways' Transport Data Feeds" and "© OpenStreetMap contributors" (linked, ODbL).
  Footer credit: "Website built and run by Bromputers", linked.

## 4. Approaches

- **A. The map engine draws everything (picked by Michael, 2026-12-16).** MapLibre GL JS draws roads, lights and markers
  on the graphics chip. Signs stay fixed to the road while moving. Costs a rewrite of the sign drawing.
- B. MapLibre for roads, a separate canvas above it for signs. Reuses the prototype's code, but signs trail while dragging.
- Ruled out: a paid map service (cost per visitor, not our look) and a full street map of our own (streets and buildings
  we do not need, much larger).

## 5. What you see

```
DESKTOP                                PHONE
+-------------------------+---------+  +-------------+
| Motorway signs   Updated 2 min ago|  | Updated 2m  |
+-------------------------+---------+  |             |
|                         | Signs in|  |     map     |
|     map, full height    | view    |  |             |
|                         | [BOARD] |  +--- drag ----+
|                  [+][-] | [BOARD] |  | 14 signs lit|
+-------------------------+---------+  | [BOARD]     |
```

- **Whole country (to about zoom 8):** blue motorways, green A roads, coast, city names. A small amber light in a black housing for
  each lit sign, thinned where they would touch. My call: the list shows the count of lit signs and the 20 most recently set
  messages that are not journey times. With them, 18 of the 20 in the saved capture were journey times, which say little on their own.
- **Zoomed in:** road numbers, junction numbers in black boxes, town names, slip roads. A small marker beside the carriageway its
  sign serves, amber when lit and dark when blank. The list shows the lit signs in view as readable boards, nearest the middle first, at most 50, then
  "zoom in to see the rest".
- **Pick a sign** (marker or list): its full-size board on a gantry, road, direction, place, and "Set at 15:47" in UK time, with the date
  when it was not today (some messages are months old). Blank signs open too and say they are blank, without a time (my call: the live file holds lit signs only). On desktop, hovering a marker shows its board in a small card.
- **A change:** when a new file arrives, lit, dark and changed signs change in place, boards in view first blanking for a moment as the
  real ones do. With reduced motion they swap at once. The map never moves by itself.
- **Links:** the address holds the map position and the chosen sign, so it can be shared; Back closes the sign. A link
  to a sign that no longer exists says so and shows the map.
- **Symbols:** drawn as the prototype's small triangle and read out as "symbol". My call, until their meaning is known.
- **Age:** "Updated 2 min ago" is the last successful check, not the last change. Over 5 minutes: a visible warning that the signs
  may be out of date. Offline: says so, and keeps the last signs. On staging a permanent "Recorded signs, not live" label.
- **If WebGL is missing:** a plain message, and the list still works.
- **Outside England:** Wales and Scotland appear as plain land without roads. Signs are England only, and the page says so.

Look: "the road atlas", as approved (palette, Overpass, night version from the system setting with a switch). The one bold thing is the LED
boards; everything else stays quiet. `DESIGN.md` is written from this before any page code. The working name "Motorway signs" stays until Michael picks one.

## 6. How it works

**Live files.** After a good collection, whether or not anything changed, the collector writes to the site's bucket:
- `live/latest.json`: when it was checked, when signs last changed, whether it is a recording, the name of the current signs file, and
  the lit signs (id, type, lines, time set). Cached for about 30 seconds.
- `live/signs-<hash>.json`: the fixed facts of every sign. Written only when they change, before the `latest.json` that names it;
  cached for a year. Old ones are
  kept: they are small, and a clean-up could delete the one in use.

A refused snapshot publishes nothing, so the page ages honestly. State is written before publishing. A failed publish fails the run, so the existing alarm
notices it, and the next minute publishes again. The page polls every 30 seconds, only while visible, and at once on return.

**Road tiles.** A repeatable script builds one PMTiles file from the full extract: roads with slip roads, junctions, coast, England's
border, cities and towns. Lines are thinned per zoom level only, never cut in the source. Target: no tile over 100 KB. The tool runs
in a pinned container. The file is not in git; its name holds its hash, which the repo records, and a script uploads it to an environment.
It is rebuilt by hand, about twice a year. Browsers read only the byte ranges they need, so CloudFront must not compress it.

**Website.** A static single page in the same repo: TypeScript and Vite, no UI framework (my call: one page, little state). Map fonts and
all other files are served from our own address; nothing is loaded from third parties, and there is no tracking.

**Hosting.** One new CDK stack per environment: private S3 bucket, CloudFront with origin access control, HTTPS only, security headers with
a strict content policy. Addresses `signs-staging.bromputers.co.uk` and later `signs.bromputers.co.uk`, DNS in Cloudflare without its
proxy, certificates in us-east-1 requested by command as the RUNBOOK says.

**Staging password.** A CloudFront Function checks a password before anything is served, live files and tiles included. The password
is never in the repo: it is kept in CloudFront's key value store, put there by hand, and in GitHub's secrets for the tests. With none set, nobody gets in.
Staging also says "noindex".

**Around it.** The GitHub deploy roles, both workflows and the smoke test learn about the new stack; the roles are deployed by hand before the
push that needs them. CI browser tests use a small committed tile file.

**Production.** The site stack is in the code and tested, but a setting in `infra/config.ts` keeps it undeployed and the collector's
publishing off there, next to the existing collection switch. Launch steps go in the RUNBOOK.

## 7. Finished means

- **Speed**, with the M25 and Birmingham on screen: 95% of frames within 20 ms while zooming and dragging; after stopping, roads and markers
  complete within 500 ms. That is on wifi, including places not seen before. On 4G the roads already loaded stay visible, only sharpening
  late, and detail is complete within 1.5 seconds (my call). Tried early, with 1,000 lit signs, before the rest of the page is built. Checked by hand on Michael's phone (a Pixel 9 Pro,
  which is high-end) and a desktop. The slow-device check is the Lenovo Tab M8 at home: 95% of frames within 50 ms and no crash (my call). Results go in the README. An automated
  run with a slowed processor guards against getting worse; its limits are set from its own first measurements.
- First load on 4G: something readable within 2.5 seconds; page code under 400 KB gzipped.
- **Roads:** checked against OpenStreetMap at five difficult places: Spaghetti Junction, M25/M1, M6/M62, Almondsbury (M4/M5) and the Dartford Crossing. No gaps,
  angular bends or missing slip roads.
- **Tests:** unit tests for the live files, board drawing, list, age and links; CDK tests for the private bucket, password and production being off;
  browser tests (Chromium and WebKit, phone and desktop sizes) in CI on a saved file, and after each staging deploy on the real site. A failure
  there blocks production, as today.
- Keyboard use, visible focus, AA contrast in both versions, no sideways scroll from 320 px, and a check at 1920 px.
- Added cost under 1 USD a month on staging, checked after a week.
- Staging is in the site monitor. README, RUNBOOK (tiles, password, certificate, launch, roll back) and DESIGN.md are up to date.
- Michael has used it on his phone and said it feels right.

## 8. Left to the builder

Exact zoom steps, how markers are placed beside the road, thinning rules, how boards become images, file layout, test tools, alarm wording, and
the sources for the coast and border (they must be openly licensed and fit the roads when zoomed in).
