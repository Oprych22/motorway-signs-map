# Stage 3b: rulings and deferred minors

Copied from the executor's ledger (git-ignored) on 2026-12-17, so the decisions taken on Michael's behalf outlive it.
Each ruling says what it costs if wrong. Michael can overrule any of them.

## Rulings

- - T1 Step 0 -> T6: IN_FORCE_RULE from the 21:05 UTC evening capture (timer from the previous session still running, pid 3817667). Ruling: build Tasks 1 (steps 1-5), 2-5 first; Step 0 and IN_FORCE_RULE are settled when the file lands, before T6 finishes — the capture lands ~21:05, T6 consumes it, order otherwise unchanged — if wrong: T6 constant edited later, one line.
- Task 2: Ruling: the handler test no longer pins 826 events, since closures over by now are dropped by the clock; it pins 0 < events <= 826 and a capture without fetchedAt failing — exact counts are held by the shift-closures tests on a fixed clock — if wrong: a replay that drops everything would still pass only if >0 fails, which it does.
- Task 3: Ruling: gusts shown rounded down (50.33 mph -> '50 mph') so a bad gust never reads under the 50 mph line; snow/rain to one decimal; the fixture is the raw Capture ({fetchedAt, pages}) as kept in S3 — matches what the reader loads — if wrong: display only.
- Task 4: Ruling: mainline floor is 21, not "60 of 109" — 88 of the 109 mainline closures are on A roads, which the network (motorways and A(M)) does not hold; all 21 motorway ones place — if wrong: none, it is a floor.
- Task 4: Ruling: within-junction closures ("Jct 6 Carriageway Closure between exit and entry slips", "up and over the slips") count as slip (card only), as the spec's wording rule says; no junction-to-junction stretch is shut by them — if wrong: 6 records would draw a whole stretch red.
- Task 4: Ruling: a title's second road clause ("... and M26 Eastbound M25 Jct 5 to Jct 2A") is not read; only the first road is placed — 1 record in the capture — if wrong: the M26 part of one closure is not drawn.
- Task 4: Ruling: "both directions" (no direction word) is unplaced 'no direction', never both by guess (Review Focus 1); no motorway title in the capture uses it — if wrong: such a closure only shows in no card.
- Task 4: Ruling: a road not in the network (A30 etc.) is 'not on the network'; 'unread' only when no road starts the title — if wrong: reason label only.
- Task 5: Ruling: fixture is test/fixtures/flood-area.json.gz, not .json — the real answer is 1.2 MB, 70 KB gzipped — if wrong: name only.
- Task 5: Ruling: OutlineCache values may carry `failedAt` beside an old outline: a refetch after 30 days that fails keeps the old outline and waits an hour before trying again (Review Focus 4: no burst of retries) — if wrong: a stale outline is used up to an hour longer.
- Task 5: Ruling: outer rings only; holes left out (a road in a hole of a flood area is still beside it) — if wrong: an alert could mark a stretch that runs through a hole.
- Task 6: Ruling: tests and code were written before the first run (RED was only "module missing"); proved instead by 4 mutations (end passed, 12 h edge, rule, symbol order), each turning exactly one test red — if wrong: untested branches remain beyond those.
- Task 6: Ruling: readIssues takes an optional onUnplaced(e, reason) so the reader can log each unplaced closure (Task 7) without a second placing pass — interface addition — if wrong: none.
- Task 6: Ruling: the file keeps flood outlines for warnings only; alerts get outline null (spec: alerts draw no area; their areas are whole river reaches and would bloat the file) — if wrong: Task 12's fit uses stretches only for alerts.
- Task 6: Ruling: closures readAt is the older of the two feeds' okAt (null if either never read); late if either is overdue — if wrong: label only.
- Task 6: Ruling: issue words: slip carriageway closure 'Slip road closed', laneClosures 'Lane closures', other 'Roadworks'; weather details 'Gusts up to 55 mph, forecast', 'Snow up to 1.5 cm an hour, forecast', 'Visibility down to 150 m, forecast', 'Rain up to 6 mm an hour, forecast', 'Rain or sleet at -1 °C, forecast' — copy, Michael can change.
- Task 7: Ruling: unplaced closures are logged once per distinct (description, reason) with a `records` count, not once per record — the capture has 469 unplaced records in force or coming up, mostly A roads; one line each would be ~70 KB of logs a run — if wrong: one log line stands for several records.
- Task 7: Ruling: flood outline cache lives in the RAW bucket (cache/flood-areas/<id>.json) and refuses ids that are not plain EA codes (no path tricks) — plan names the prefix, not the bucket — if wrong: Task 8 grants on the raw bucket.
- Task 8: Ruling: s3OutlineCache.get lists its exact key (prefix-scoped ListBucket) before GetObject, instead of granting bucket-wide ListBucket as the traffic reader has — keeps the plan's least privilege; a missing key would otherwise be 'access denied' and fail every run for a new flood — cost: one LIST per shown flood per run (fractions of a cent).
- Task 8: Ruling: the pipe retries a stream batch 3 times, then drops it (MaximumRetryAttempts 3) — default is to retry until the record expires, blocking the shard; the 15-minute run catches up anyway — if wrong: a change shows up to 15 minutes late.
- Task 8: Ruling: the reader's alarms have actions on whenever the reader exists (it only exists with a site); the plan said nothing on scheduleEnabled — if wrong: none on staging.
- Task 8: Ruling: test helper expectTagged reads AWS::Pipes::Pipe tags as a map (CloudFormation's shape for that type) — test-only.
- Task 9: Ruling: the recording's issues are written as issues-0.json and issues-1.json (the two-recording scheme replay.sh and vite already use) and `npm run issues -- local` reads issues-0.json, not .local/live/issues.json — the home preview's replay writes issues.json there itself — if wrong: path only.
- Task 9: Ruling: the recording's issues are of a fixed evening, 2026-12-17 22:10 UTC (the saved weather's), built by savedIssues() in e2e/recording.ts, which recorded-signs imports — one builder for preview and browser tests — if wrong: card times show that night's dates.
- Task 9: Ruling: the e2e Site serves no issues.json until a test calls site.issues(file), so the 3a browser tests are unchanged — if wrong: none.
- Task 10: Ruling: symbols use icon-overlap always + ignore-placement (plan said they compete for room) — with sign markers along every motorway from zoom 8, a contest hid nearly all symbols in the first screenshot; one per stretch at most, so all can show — cost if wrong: crowding where many stretches share a symbol, judged at the checkpoint.
- Task 10: Ruling: symbol offset via 16 compass bins in a match expression, leader as a rotated dotted image — MapLibre cannot build an offset from a computed angle — cost if wrong: up to 11 degrees off the true perpendicular.
- Task 10: Ruling: preview-only web/src/demo-issues.ts (?issues=demo, &leader=0) committed on the branch for the checkpoint — must be deleted after Michael chooses, before review — cost if wrong: demo code reaching staging if forgotten (README item 6 lists it).
- Task 11: Ruling: the worst leads (spec 5.2): with a closure in force and a queue on the signs, the closure leads and the signs follow as "Signs: queue" + who says so — the brief's "the closure under it" read against the spec, which says the heading and swatch say the worst wherever it came from — if wrong: order of two blocks in the card.
- Task 11: Ruling: issueTime gives a day only when the time is more than 12 h from now and not today (weekday within 6 days, else the date, year if not this year), and an end within 24 h of a start shown without a day takes none ("21:00 to 06:00" in the BST test, 17 h away) — the brief's examples fix those outputs — if wrong: a day word missing or extra.
- Task 11: Ruling: source lines are their own muted line ("Open-Meteo") rather than after a full stop on the same line; a late source greys all its lines (class `late`) — copy layout only.
- Task 11: Ruling: weather words are the reader's detail with "at 22:00" (now) or "from 03:00" (coming up) put before ", forecast" — the Issue carries no value field — if wrong: a detail without ", forecast" gets the time at its end.
- Task 12: Ruling: "Now on the motorways" sits AFTER the biggest hold-ups, not above them (spec 5.3 mock) — the sheet's h2 "Biggest hold-ups now" is its peek title on phones and 3a's tests read it; putting the summary above would read "Biggest hold-ups now / Now on the motorways / Closed..." — if wrong: Michael may want it on top; swap two lines in index.html and the h2 wording.
- Task 12: Ruling: the "Floods" line counts every stretch with a flood in force (as the reader's counts.floods), weather each stretch under its worst kind only (as counts.weather); the brief's test numbers are kept in spirit (my test has gust stretches also flooded, so Floods 10) — if wrong: counts only.
- Task 12: Ruling: weather words duplicated in web/src/list.ts (the page imports only types from src/) — if wrong: a word changed in one place only.
- Task 12: Ruling: "nothing picked" not tested in listFor: the summary follows 3a's hold-ups, which show under zoom 8 whatever is open (listFor has no picked input) — if wrong: summary visible behind an open card at country zoom.
- Task 13: Ruling: the saved evening has no bad weather and no floods on the motorways, so e2e/recording.ts issuesWith(now, {weather, flooded}) adds made-up gusts and a flood warning (and makes every source fresh) — test data only — if wrong: the tests do not exercise the real weather parser end to end (unit tests do).
- Task 13: Ruling: "bands-closed features > 0" checked as red pixels on the map (seeOnMap alert > 20) at a closure-only stretch: e2e has no handle on the map's features, and the 3a tests judge bands by pixels — if wrong: none.
- Task 13: Ruling: a11y finding fixed: a long stretch card scrolls and #sign was not keyboard-reachable (axe scrollable-region-focusable); #sign gets tabindex="0" — cost: one more tab stop in the panel.
- Task 13: Ruling: the e2e Site now serves an empty, fresh issues.json by default (it 404'd, failing "a whole visit, without anything the browser complains about" in all 4 browsers); null still means none — reverses Task 9's "no issues.json until site.issues()" — if wrong: none; the empty file draws nothing.
- Task 13: Ruling: symbol ink thresholds from measurement: a symbol adds ~85 ink pixels, so fresh > base+40, 21-minute-old < base+15, after viewAtRest — if wrong: flaky on a different renderer.
- Task 13: Ruling: speed test runs with weather on every third stretch (all kinds), a flood area and the saved closures, fresh each run — far more than a real night.
- Final: fixed I1 a flood whose outline failed vanished from the page — read.test placed:false + list.test 'Floods: 2 areas not drawn' RED→GREEN; cards cannot list it (its stretches are unknown without the area) — Ruling: list only.
- Final: Ruling: reviewer's "LIST before GET per flood" disagreement — kept for least privilege; the surge fix (8 at once) removes the time cost it added — cost if wrong: one LIST a flood a run.
- Final: Declined-to-judge: Pipes and dynamodb:ListStreams scoped to the stream ARN — Ruling: check the pipe's state after the staging deploy (Task 14 step 2) — cost if wrong: the pipe fails, the 15-minute schedule still runs the reader.

## Deferred minors (from the whole-branch review)

- M1 stale issues stay drawn when traffic was never read and issues age out (main.ts drawBands early return).
- M2 the 20-minute age is applied only on a good signs check.
- M3 a corrupt outline cache entry or failing put fails every run until fixed by hand.
- M4 two concurrent runs (SQS maxConcurrency 2) can let an older file overwrite a newer one for up to 15 minutes.
- M5 the card's lead requires confirmed, so it depends on IN_FORCE_RULE staying 'active'.
- M6 issues.json shape check does not check floods[].outline or issue entries.
- M7 a weather kind bad now and later shows in both "Also here now" and "Coming up".

## Review fixes

- I3 compass word alone read as a direction — place.test 'East Reading' / 'West Quadrant' RED→GREEN, suite 100/100 issues; both captures re-read: only 2 titles changed, both now right.
- I1 a flood whose outline failed vanished from the page — read.test placed:false + list.test 'Floods: 2 areas not drawn' RED→GREEN; cards cannot list it (its stretches are unknown without the area) — Ruling: list only.
- I2 flood surge could time the reader out — run.test surge (≤8 at once, 10 new a run, rest unmarked) + short-of-time RED→GREEN; floods.test mayFetch RED→GREEN.
- (re-graded from disputed ruling to Important, breaks the plan's Global Constraint "everything new in AWS only with a site") stream on in production — infra test RED→GREEN. Suite 1178/1178, e2e issues+map 101 passed.
