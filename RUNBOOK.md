# Runbook: motorway signs

How to run, fix and restore it. Everything is in eu-north-1, and commands run from this folder.
Sign in first with `aws login`, then `export AWS_REGION=eu-north-1`.

| | staging | production |
|---|---|---|
| Signs come from | saved captures under `seed/` | National Highways, 5 calls a minute |
| Signs schedule | on | off until NH has answered and Michael says so |
| Other sources | all nine; closures and speed limits from captures under `seed-closures/` and `seed-limits/`, the rest live | closures, speed limits, floods and bank holidays |
| Deployed | by every push to `master` | by hand |
| Status | live since 2026-12-15 | deployed 2026-12-15, signs collection off |

Names are `motorway-signs-<env>-...`: `collector`, `collect` (schedule), `contract` (production only),
`state` (table), `alerts` (SNS topic), `source-<name>` (a Lambda and schedule for each other source), `source-check`,
`sources` (their table). The raw bucket's name is generated:

    aws cloudformation describe-stack-resources --stack-name motorway-signs-staging-data \
      --query "StackResources[?ResourceType=='AWS::S3::Bucket'].PhysicalResourceId" --output text

## Deploy

- Staging: push to `master`. `gh run watch` follows it; it ends with `scripts/smoke.sh staging` and browser tests on the real address.
- Production: `gh workflow run deploy-production.yml --ref master`. It refuses a commit that is not green
  on staging. The smoke test checks the stacks and the schedule, and never starts a collection.
  If GitHub answers 404 "not found", it has not registered the workflow (seen 2026-12-15, when the file had only
  been in the repository's first push). `gh workflow list --all` shows which it knows.
- The staging smoke test also runs every other source once, against the real public services. One of them being down
  turns the deploy red and holds production back: check the log it names, then `gh run rerun <run id> --failed`.
- After the smoke test, CI runs the `@deployed` browser tests on staging. A failure there holds production back too.
  One push to `master` runs at a time, deploy and browser tests together. Pushes that come while one runs wait, and
  only the newest of them runs: the others show as cancelled, and production refuses them (push or rerun the newest).
- The roles GitHub uses (`motorway-signs-github`) are deployed by hand, before a push that needs new permissions:
  `ALERT_EMAIL=<address> npx cdk deploy --exclusively motorway-signs-github`.
- Both deploy roles can use the same CDK role, so they are not a wall between staging and production.

## Browser tests

    npm run e2e:container                     # Chromium and WebKit in the image of CI, with saved signs; about 10 minutes
    npm run e2e:container -- -g "by keyboard" # the tests with these words in their names
    npm run e2e                               # the same without Docker, where the browsers and their libraries are installed

They build the page into `.local/e2e` and serve it themselves, so nothing else has to run. What failed leaves a recording
under `.local/e2e/results` (in CI: the `browser-tests` file of the run): `npx playwright show-trace <trace.zip>`.

On staging, reading only. The password does not show on screen or in the shell history, and no recordings are kept:

    read -rs SITE_PASSWORD && export SITE_PASSWORD
    SITE_URL=https://signs-staging.bromputers.co.uk npm run e2e:container -- --grep @deployed
    unset SITE_PASSWORD

- The speed test only compares in CI, against `CI_LIMIT` in `e2e/speed-limit.ts` (set 2026-12-17), and while the past plays
  against `CI_LIMIT_PLAYING` (set 2026-12-19). With a limit set to null each CI run gives the
  warning "Speed not judged" with the numbers to write there. Take the highest of the first three runs, and again after a change of machine. One of the three runs may not count
  (a slow moment of a shared machine): it is left out. Two that do not count fail the test once there is a limit.
- A new version of `@playwright/test` needs the image of the same version in `ci.yml`, twice; a unit test says so.

## The site

Staging (recorded signs) at https://signs-staging.bromputers.co.uk and, since 2026-12-18, production (live signs) at
https://signs.bromputers.co.uk; `site` in `infra/config.ts`. A distribution in front of a private bucket:
the page at `/`, the live files the collector writes under `/live/`, the road tiles under `/tiles/`. On both a
CloudFront Function asked for a password before all three; since the launch only staging's does (`password` in
`infra/config.ts`). User `signs`; the password is in the site's key value store and in the GitHub secret `STAGING_SITE_PASSWORD`. Production's
check record is the `_7d3067d0…` CNAME under `signs` in Cloudflare (DNS only): keep it, renewals use it.

**The first deploy, in this order** (CI's smoke test needs every step before it):

1. The certificate for the domain in us-east-1, its check record in Cloudflare (DNS only), its ARN in `infra/config.ts`.
   Until then `cdk deploy` refuses the site stack on purpose. Staging's: requested 2026-12-17, issued, RSA 2048. Its check
   record is the `_44e15b2d…` CNAME under `signs-staging` in Cloudflare (DNS only): keep it, renewals use it. AWS renews
   it by itself once CloudFront uses it; `aws acm describe-certificate --region us-east-1 --certificate-arn <arn>
   --query Certificate.RenewalEligibility` says ELIGIBLE from then on.
2. The GitHub roles: `ALERT_EMAIL=<address> npx cdk deploy --exclusively motorway-signs-github`.
3. The site stack: `ALERT_EMAIL=<address> npx cdk deploy --exclusively motorway-signs-staging-site`.
4. The password: `scripts/set-site-password.sh staging` (below).
5. The tiles: `tools/tiles/build.sh`, then `scripts/upload-tiles.sh staging`.
6. Cloudflare: `signs-staging` as a CNAME to the stack's `DistributionDomain` output, proxy off.
7. Merge to `master`. CI deploys the rest, puts up the page and runs the smoke and browser tests on the real address.

**Set or change the password:** `scripts/set-site-password.sh staging`. It asks twice without showing it, wants 20
characters or more (`openssl rand -base64 24` makes one) and no colon, and puts it in the store and the GitHub secret
together, so the two cannot drift apart. The store keeps the whole header (`Basic ` + base64 of `signs:<password>`),
not the password. It is live within seconds. Check: `curl -sI https://signs-staging.bromputers.co.uk/` answers 401.

**Everyone gets 401:** the store is empty or was replaced. A change that replaces it (renaming it in CDK, for one) starts
it empty, and the function refuses everything when it has nothing to compare with. Run the password script again.

**Tiles:** a new build of the tiles has a new file name (its hash) in `data/tiles.json`. Upload it with
`scripts/upload-tiles.sh staging` before pushing the commit that names it: `deploy-site.sh` refuses to put up a page
whose tile file is not in the bucket, and the smoke test checks it too. Old tile files stay, for pages still open.

**Roll back the page:** revert and push, like anything else. `deploy-site.sh` deletes nothing and uploads `index.html`
last, so the old page's files are still there and a page already open keeps working. The page is asked for again after a
minute; to have it sooner, `aws cloudfront create-invalidation --distribution-id <id> --paths /index.html`.

**Caching with a password:** the page, the live files and the tiles are sent `Cache-Control: public`, so that CloudFront
keeps them. A shared cache between a visitor and CloudFront could then keep a copy for others too. Over HTTPS only a
proxy that opens TLS (a company one, say) could. Accepted: staging's signs are recorded ones, and production's are
shown to everyone since the launch, so there the question is gone.

### Launch

DECIDED by Michael 2026-12-19: open to everyone at https://signs.bromputers.co.uk, under the name "Motorway signs". The licence
allows showing the data and its history (https://developer.data.nationalhighways.co.uk/terms, read 2026-12-19). Steps 3 to 8 were done on
2026-12-18 with a password. The code for the launch is written: `password: false`, the About page, the page for a missing address, the
files for search engines and AI assistants, and the picture for shared links.

**DONE 2026-12-20, 00:03 to 00:20 UTC**, all but g. What was done, in this order:

a. The browser tests in all browsers: `npm run e2e:container`.
b. Merge and push to `master`; staging goes green. Staging keeps its password and `noindex`: `curl -sI` answers 401.
c. `gh workflow run deploy-production.yml --ref master`. Its Diff step should show the password function and its key value store
   going and the `X-Robots-Tag` header with them. From the Deploy step to the Page step, some minutes, the old page is open to
   everyone; that is harmless. The smoke test then says "Site: live files", not "closed without the password".
d. Look: `curl -sI https://signs.bromputers.co.uk/` answers 200 without `X-Robots-Tag`, and `/no/such/page` answers 404.
e. `gh secret delete PRODUCTION_SITE_PASSWORD`. It is not used any more; a left-over one does no harm.
f. Steps 9 and 10 below.
g. Step 0, the tablet, if it has not been done: Michael.

**The steps in full**, for a new name (3, 4, 7 and 8 again) or a new site. Each is checked before the next.

0. **Tablet.** `?measure` on the Lenovo tablet passes: 95% of frames within 50 ms, and no crash (left open when stage 2
   closed, 2026-12-17).
1. **Name.** DONE 2026-12-19: "Motorway signs", at `signs.bromputers.co.uk`; below, `<domain>`. Another domain also goes into
   `ORIGIN` in `web/site-files.ts` (a test says so).
2. **Collection.** DONE 2026-12-18 (signs and closures). The site shows what production collects, and it must be live
   signs, never a recording.
3. **Certificate.** DONE 2026-12-18. As in the first deploy, for `<domain>` in us-east-1, check record in Cloudflare (DNS only).
4. **Config, one commit.** DONE 2026-12-19. In `infra/config.ts`: `production.site = { domain: '<domain>', certificateArn: '<arn>',
   password: false }`. Tests that pin "production has no site" fail on purpose: change them in the same commit.
   Push to `master`, staging goes green.
5. **Roles.** DONE 2026-12-18. `ALERT_EMAIL=<address> npx cdk deploy --exclusively motorway-signs-github`: the production role may now
   deploy the site stack and put up the page. The diff should show only that.
6. **Tiles.** DONE 2026-12-18. `scripts/upload-tiles.sh production`, before the deploy: `deploy-site.sh` refuses a page without them.
7. **Deploy.** `gh workflow run deploy-production.yml --ref master`. It deploys the site stack, the collector now
   writes live files, the traffic reader comes with the site (its queue and two alarms too), so does the issues reader
   (the table's stream, its pipe, queue, schedule and two alarms; check `npm run issues -- production` after 15 minutes), the Page step puts up the
   page, and the smoke test checks page, live files, `traffic.json` and tiles, open. Check the reader's log says
   `written` after the next sign change (see "The traffic reader").
7a. **Closures live.** Production's closures are on since 2026-12-18. Left: the planned closures every 10 minutes, not hourly, so a closure in force draws within
   minutes (spec 3b, 5.4). Production never replays.
8. **DNS.** DONE 2026-12-18. In Cloudflare, `<domain>` as a CNAME to production's `DistributionDomain` output, proxy off.
9. **Checks from outside.** `~/code/bromputers-kit/ops/site-health.sh https://<domain>/` passes 9 of 9 and
   `~/code/bromputers-kit/ops/ai-readiness.sh https://<domain>/` passes; then the `@deployed` browser tests with
   `SITE_URL=https://<domain> npm run e2e:container` (no password: `infra/config.ts` says that the site is open).
10. **Site monitor.** DONE 2026-12-20. The entry in `~/code/site-monitor/sites.yaml` expected 401: make it 200 (`expect` the
    page's title, from Cloudflare and Kuma), `npm run sync:kuma`, `npm run check:cloud`.

Without a password the `X-Robots-Tag: noindex` goes too, so search engines find it from then on.

**What search engines and AI assistants read** is made by `web/site-files.ts` when the page is built, from the words of the pages:
the tags in each head, `robots.txt`, `sitemap.xml`, `llms.txt`, `llms-full.txt` and `facts.jsonld`. After changing the words of a page, set
its day in `PAGES` there. The questions on About are its FAQ data too. The picture for shared links: `e2e/share-image.ts`.
National Highways asks that its branding guidelines are followed (licence, 20(b)) but links to none, and none for users of the data were
found (2026-12-19). So: their attribution word for word, no logo, and About says that this is not their site.

**Close production again:** `password: true` in `infra/config.ts`, the production workflow (its smoke test ends red: no password
yet, and nobody gets in), `scripts/set-site-password.sh production`, then the workflow once more.

**Undo a launch:** delete the DNS record (seconds). To take the site down for good, `site: null` for production and run
the production workflow, so the collector stops writing live files; the workflow deploys only the stacks it lists and
leaves the site stack. Then `aws cloudformation delete-stack --stack-name motorway-signs-production-site`. The bucket
is kept (removal policy), tiles and all, and has to be emptied and deleted by hand if it is not wanted.

## Roll back

A deploy that fails half way is rolled back by CloudFormation. For one that worked but is wrong:
`git revert <commit>` (a branch merge needs `git revert -m 1 <merge commit>`), push, wait for staging to go green,
then run the production workflow. If production is paused by hand at the time, its smoke test ends red with "the
schedule is DISABLED": the deploy itself worked.
The bucket and the table are kept even if their stack is deleted. Wrong data: see Restore.

## Store or rotate the National Highways key

1. Make a new key in the National Highways developer portal and put it in `.env` as `NH_API_KEY=...`.
2. Store it. The key does not show on screen, in the shell history or in the process list:

       aws ssm put-parameter --region eu-north-1 --name /motorway-signs/production/nh-api-key \
         --type SecureString --overwrite --query Version \
         --value file://<(sed -n 's/^NH_API_KEY=//p' .env | tr -d '\n')

   It prints the version number, one higher each time. No deploy is needed: the collector drops its copy of the
   key when a run fails, so after the old key stops working at most a run or so per running Lambda is lost.
3. Check it (5 calls to National Highways, stores nothing; expect a `signCount` of at least 3000):

       aws lambda invoke --function-name motorway-signs-production-contract /dev/stdout

   With collection on, this shares the limit of 10 calls a minute with the collector.
   The same for closures (about 3 calls, stores nothing; expect `planned` of at least 50, it was 821 on 2026-12-16):

       aws lambda invoke --function-name motorway-signs-production-contract \
         --cli-binary-format raw-in-base64-out --payload '{"check":"closures"}' /dev/stdout

## Alarms

Emails come from SNS. First look at the log: `aws logs tail /aws/lambda/motorway-signs-<env>-collector --since 30m`.

| Alarm | Means | Do |
|---|---|---|
| `collector-errors` | 3 of the last 5 runs failed | The log says why. "too few signs" or a shape error: the snapshot is kept under `raw/rejected/`; compare it with a good one. 401 or 403: the key. |
| `stale` | No sign changed for over 15 minutes in the daytime, or no run has succeeded | No errors in the log: National Highways has stopped updating, or the schedule is off. It is the only alarm that notices a stopped schedule; allow 20 minutes. |
| `contract-errors` (production) | The 03:00 check of the signs, the 03:10 check of the closures or the 03:20 check of the speed limits failed: the format changed, the key was refused or NH is down | Its log is `/aws/lambda/motorway-signs-production-contract`. Invoke it again (above). It clears by itself, which does not mean it is fixed. |

| `traffic-errors` | The traffic reader failed 3 times or more in 15 minutes | `aws logs tail /aws/lambda/motorway-signs-<env>-traffic --since 30m`. "latest.json is missing" or "signs-... is missing": the collector's files; AccessDenied: the reader's role. |
| `traffic-dead-letters` | A new `latest.json` could not be read into `traffic.json` after 3 tries | The same log says why. Once fixed, the next sign change writes a new picture by itself; purge the queue (below) and the alarm clears in about 8 minutes. |
| `issues-errors` | The issues reader failed 3 times or more in 30 minutes | `aws logs tail /aws/lambda/motorway-signs-<env>-issues --since 1h`. A store or S3 error: the role or the table. Flood areas are fetched 10 new ones a run at most and never with under 20 s left, so a flood surge alone should not do it. |
| `issues-dead-letters` | A run of the issues reader failed 3 times in a row | The same log says why. Once fixed, the 5-minute schedule writes a new file by itself; purge `motorway-signs-<env>-issues-dead` (as for the traffic queue, below). |
| `roadworks-dead-letters` | A message about local roadworks could not be stored after 3 tries | `aws logs tail /aws/lambda/motorway-signs-<env>-roadworks-store --since 1h`. "An event without its reference, time or number": Street Manager changed the format. See "Roadworks". |
| `roadworks-receive-errors` | The public address for Street Manager failed 10 times or more in 15 minutes | `aws logs tail /aws/lambda/motorway-signs-<env>-roadworks-receive --since 30m`: the queue, or Amazon's certificate could not be fetched. SNS sends again by itself. Refusals (403) are not failures. |
| `roadworks-silent` | Street Manager has sent nothing for 3 hours of the day, or the publisher has stopped | See "Roadworks". |
| `sources-late` | A source besides the signs has had no good answer for too long, or the checker itself has stopped | `aws logs tail /aws/lambda/motorway-signs-<env>-source-check --since 1h` names the source; then read the log of `source-<name>`. See below. |

A snapshot 2 to 20% short is refused for 10 minutes, then believed. More than 20% short is never believed.

## The traffic reader

Where an environment has a site (staging today, production at launch), each new `live/latest.json` goes through
EventBridge to the queue `motorway-signs-<env>-traffic`, and the Lambda `motorway-signs-<env>-traffic` writes
`live/traffic.json`: what the lit signs say about the roads (bands, hold-ups, speeds). It always reads the newest files,
skips a `changedAt` it has read, never writes over a newer picture, and writes only over the version it read (two can
run at once). On staging it writes about once a minute (the replay); its log line has `"outcome":"written"`, `"same"` or
`"older"`, and lists every message it could not read as `{"unread": ...}`. To see what the signs say by kind:
`npm run messages -- staging`.

Purge the dead-letter queue after a fix or a drill:

    aws sqs purge-queue --queue-url $(aws sqs get-queue-url --queue-name motorway-signs-<env>-traffic-dead --query QueueUrl --output text)

The page draws grey bands and says "Traffic last read at HH:MM" when `traffic.json` is over 5 minutes behind the signs.

## The issues reader

Where an environment has a site, the Lambda `motorway-signs-<env>-issues` writes `live/issues.json`: closures, bad
weather and floods placed on stretches, now and in the next 12 hours (spec
`docs/superpowers/specs/2026-12-17-stage-3b-current-issues-design.md`). It runs from the queue
`motorway-signs-<env>-issues`, fed two ways: an EventBridge pipe from the `sources` table's stream (any change to an
event; the stream exists only where there is a site) and the schedule `motorway-signs-<env>-issues`, every 5 minutes,
because "now" moves with the clock and the page hides speed limits 15 minutes after the reading this file tells of. Every run reads the whole store, so a repeated run is harmless. After 3 failed tries
a message goes to `motorway-signs-<env>-issues-dead`.

- What it last wrote: `npm run issues -- staging`; with `--unplaced`, the closures it could not place in the last hour.
- Speed limits: the lowest in force of each sort on each stretch and the parts it covers, as `limits` (spec stage 5, A). One log line a run, `{"limits": ..., "notPlaced": {...}}`,
  counts those left out: `unread` are within a junction or on a slip road, `not on the network` mostly A-roads, `hardly on the stretch` under 200 m of it,
  and `not a speed we know` should never be there. A late source counts for nothing, so `sources-late` is the only place that says why limits are gone.
- Flood areas are cached in the raw bucket under `cache/flood-areas/`, fetched again after 30 days; a failed fetch is
  tried again after an hour. Until a flood's area is had, the list counts it as "area not drawn".
- Staging replays the 2026-12-15 closures moved onto today (`CLOSURES_REPLAY_OF`), so they always say "replayed".
- In force: only closures National Highways marks `active` (`IN_FORCE_RULE`); it does so 1 to 2 hours after the
  published start (evening capture, 2026-12-17). A planned one inside its window shows as "not yet confirmed".
- The page shows nothing from a file over 20 minutes old, and the signs' bands do not depend on it.

## The road network

`data/network.json.gz` is made from an England OpenStreetMap file: `tools/roads/README.md` for the extract, then
`npx tsx scripts/build-network.ts --extract <file>` and `npx tsx scripts/build-stretches.ts`. Read the changes in `data/network-gaps.md`.
Junctions that signs number otherwise than the map are in `CORRECTIONS` in `scripts/build-network.ts`; the build stops when the map has
changed there. A road with numbered junctions is added in two lists: `NUMBERED_A_ROADS` in `tools/roads/extract.py` and in
`src/network/place.ts`. After a change of the network, make the history again ("The history").

## Diversions

National Highways' emergency diversion routes, shown on the card of a stretch that is closed without a plan
(`src/diversions/decide.ts` has the rule; what is planned is `plannedShut` in `live/issues.json`, and a road in its `roads`, with a planned closure that nobody
could place, has no routes at all). Planned closures with `goneAt` in the events table have left the feed; they are remembered for 3 hours,
for this rule only. The routes are files in the repo, not a live source: `data/diversions.json` says which
closed road has a route, `data/diversions/` holds one small file for each. `scripts/deploy-site.sh` uploads them to
`diversions/<version>/` when that version is not whole in the bucket; the first time takes about a minute.

Refresh them every few months. A test fails when the download is 12 months old.

1. `npx tsx scripts/build-diversions.ts`. It downloads the open data once (no key) to `.local/diversions/`; `--from
   .local/diversions` builds again without asking. It stops, and changes nothing, when fewer than 200 roads get a route.
2. Compare the numbers it prints with the last ones: on 2026-12-19, 341 closed roads (307 of them single stretches) and 374 of
   1,031 stretches. `.local/diversions/left-out.json` says why each other route was left out. Where in doubt it leaves one out.
3. Put the day of the download on the About page (`web/about.html`, "Diversions"; a test compares them).
4. `npx vitest run test/scripts/build-diversions.test.ts test/diversions`, look at a few changed files, commit, push.

A wrong route on the page: add its `DiversionRouteID` (like `M6/J33/J32/1`, in the download's layer 2) to `WRONG` in the script with the
reason, do steps 1 to 4, deploy. Then find the rule that let it through.

Signs also show codes for the symbols ("Diversion / follow / [hc83]"). Nobody has published what they mean, so the page does not
say. The traffic reader logs each sign that shows one, as `{"diversion": "<sign id>", "says": "..."}`: filter its log on `diversion`.

## The history

Two Lambdas in the stack `motorway-signs-<env>-history`, both writing only files that can be made again.

- `motorway-signs-<env>-history`, at 4, 19, 34 and 49 past: makes this UTC hour and the one before again in full from the raw snapshots.
  It writes `history/replay/<day>/<hour>.json`, `history/signs-*.json` and `history/days.json` to the site bucket, and rows for Athena to
  the raw bucket (`history/spans/`, `history/coverage/`). Making an hour twice does no harm. By hand, for any range (it asks for 6 hours at a time):
  `npm run history -- remake <env> --from 2026-12-18T11:00:00Z --to 2026-12-19T00:00:00Z`
- `motorway-signs-<env>-nightly`, at 04:30 UK time: adds up the days until yesterday with Athena (workgroup and database of the same
  stack) and writes `history/week.json` and `history/areas.json`. Nothing depends on the hour, so after a failure just invoke it again.

Alarms: `history-late` (nothing written for an hour) and `history-nightly`. Read the Lambda's log. Neither collecting nor the live map
depends on them, so there is no hurry: raw snapshots stay, and missed hours can be made by hand as above.

First time in an environment, or after a change of the rules, in this order:

1. Deploy. The jobs make only this hour and the one before.
2. `npm run history -- checks <env> --from <start> --to <now>`: the records of good checks from before they were kept, out of the
   collector's log (14 days). Only needed once. Before step 3, or quiet minutes count as unknown: gaps in the bar, queues cut short.
3. `npm run history -- remake <env> --from <start> --to <now>`.
4. Invoke `motorway-signs-<env>-nightly` once.
5. `npm run history -- compare <env> --day <yesterday>`: the SQL against the code, over the rows kept and over made-up ones with the
   clock changes and Christmas. It must say "Same" six times. Run it after every change in `src/history/queries.ts` or `sums.ts`.

The switch is `history` in `infra/config.ts`. Switched off, the stack is no longer deployed but not removed either: delete it by hand
(`npx cdk destroy` while it is still in the config, or in CloudFormation). Its files stay, and the page goes by the files: as long as `history/days.json` is there, visitors see the time bar
and the Problem areas page. To hide the past, empty `history/` in the site bucket too, after the stack is gone, or the job writes it again.
The file `problem-areas.html` itself stays on the site, without figures.

## The other sources

Each has its own Lambda, `motorway-signs-<env>-source-<name>`. A run fetches, saves the raw answer under
`raw/<name>/`, then updates the `sources` table and, last of all, the `FRESH` record that the checker reads.
Times are UTC. Schedules, limits and parsers are all in `src/events/registry.ts`.

| Source | From | Runs | Late after |
|---|---|---|---|
| `closures-unplanned` | National Highways, the last 24 hours | every odd minute | 15 min |
| `closures-planned` | National Highways | hourly at :30 | 150 min |
| `speed-limits-unplanned` | National Highways, set on signs in the last 24 hours | every even minute but :30 and :44 | 15 min |
| `speed-limits-planned` | National Highways, for roadworks | hourly at :44 | 150 min |
| `weather` | Open-Meteo (raw copies only) | every 30 min; staging every 3 hours | 100 min; staging 400 |
| `warnings` | Met Office | every 10 min | 45 min |
| `floods` | Environment Agency | every 15 min | 60 min |
| `tfl` | Transport for London | every 5 min | 30 min |
| `holidays` | gov.uk | daily at 04:00 | 50 hours |

The checker runs every 15 minutes and fails when a source is late; two failures in a row raise the alarm. So the email
comes 15 to 35 minutes after a source has become late. A failed run changes nothing: the last good events stay.

What to expect from a failing source:
- A shape error means the format changed. The answer that caused it is already in `raw/<name>/`.
- `floods`: a time in an unknown format fails the run on purpose.
- `closures-*`: one unreadable time becomes empty for that record only. A last page with 500 or more records fails,
  because it probably means the answer was cut short.

- `speed-limits-*`: only what is in force is kept. A last page of exactly 500 or 1,000 records fails, as above. "Too many pages (over 3)"
  means that a day of limits on signs no longer fits in 3 calls: ask for fewer hours (`src/sources/limits.ts`), never for more pages.
- The key allows 10 calls a minute for all National Highways feeds together; the signs never wait, and closures and speed limits share 3 in any
  60 seconds, counted in the `sources` table (`national-highways`, `CALLS`). With the signs at 5 pages, answers of even speed and no retries that
  is at most 10 in any 60 seconds; with retries it can be more, and National Highways answers 429, which the signs ask again while they have a retry left.
- "No room for another call to National Highways in this run" now and then means long lists, and the next run tries again; all the time, that a
  feed has grown and needs a slower schedule. `test/sources/budget.test.ts` plays two hours of the schedules; a new feed goes in there first.

Try one by hand: `aws lambda invoke --function-name motorway-signs-<env>-source-<name> /dev/stdout`. `closures-*` and
`speed-limits-*` wait for room within the key's 10 calls a minute, but an extra run can push the next one out: in production leave them to their schedule.

**The speed limits that staging plays back** are in the raw bucket under `seed-limits/`, moved by whole days and always in force. Upload them
before the first deploy with speed limits, or staging's two sources fail, its smoke test too, and `sources-late` goes off:

    npx tsx scripts/limit-seeds.ts        # makes two files in .local/seed-limits/, asks nobody
    RAW=$(aws cloudformation describe-stack-resources --stack-name motorway-signs-staging-data \
      --query "StackResources[?ResourceType=='AWS::S3::Bucket'].PhysicalResourceId" --output text)
    aws s3 cp --recursive .local/seed-limits/ "s3://$RAW/seed-limits/"
    aws s3 ls --recursive "s3://$RAW/seed-limits/"      # planned/2026/12/19/2240.json.gz and unplanned/2026/12/19/2304.json.gz

### Switch a source on in production

Only after Michael has said so for that source. Still off: `weather` (is our use non-commercial? ask Open-Meteo), `tfl` and
`warnings` (terms on storing and republishing not read yet). `closures-*` ON since 2026-12-18, with the signs; `speed-limits-*` on his word
of 2026-12-19.

1. Add it to `production.sources` in `infra/config.ts` and change the tests that name the list, in
   `test/infra/config.test.ts` and `test/infra/sources-stack.test.ts`. Those of National Highways also need `scheduleEnabled: true`.
2. Push, wait for staging to go green, run the production workflow.
3. Until its first run it counts as late. Invoke it once by hand (above), as `holidays` runs only once a day. Anything from National Highways
   you do not invoke: wait for the next minute in its schedule (table above) and look at its log.

Off: take it out of the list the same way. Off right now: the `schedule` function below works for a source too, if you
replace `collect` by `source-<name>` in its two places; expect `sources-late` to go off.

## Road features

The refuge areas and emergency telephones are one file, `data/road-features.json`, made by hand from National Highways' Road Limits and Features
(its bus stops are left out on purpose: `scripts/build-features.ts` says why). Nothing in AWS reads it: it goes up with the page,
under a new name each time it changes, so a deploy is all it needs.

Read it again when the test "National Highways was asked less than a year ago" fails, or after a new `data/network.json.gz` (then the second step
alone, with pages that are still there):

1. Download, in the project folder. About 8 calls, 2 in each even minute but :30 and :44, so it takes some 8 minutes; production uses the same key
   and its limit of 10 a minute. The key is not shown. Do not run it beside the contract check (above), or twice at once.

       NH_API_KEY="$(sed -n 's/^NH_API_KEY=//p' .env)" npx tsx scripts/fetch-features.ts .local/features

   It stops at the first refusal (429): wait a few minutes and start again.
2. Build, with the day of the download, which the cards show:

       npx tsx scripts/build-features.ts .local/features 2026-12-19

   It prints what was kept and why the rest was not. On 2026-12-19: 438 of 438 refuge areas, 5,319 of 6,949 phones (most others are on A roads or links; 17
   of the 148 under "other direction" have the marker letter and the place of the other carriageway).
   68 KB gzipped. `unread` above 0 means that the format changed.
3. If the day changed: set it in "Where the data comes from" in `web/about.html` too (a test compares them), and `changed` of that page in
   `web/site-files.ts`.
4. `npx vitest run test/features test/site-files.test.ts`, commit, push.

## Roadworks

Local roadworks come from Street Manager (Department for Transport), which posts every change to an address of ours by way of its Amazon SNS topic.
`roadworks-receive` checks the signature and queues it, `roadworks-store` keeps the newest state of each permit in the table
`motorway-signs-<env>-roadworks`, and every 15 minutes `roadworks-publish` writes `live/roadworks/`. On in an environment when `roadworks` is true in
`infra/config.ts`. Design: docs/superpowers/specs/2026-12-22-local-roadworks-design.md.

**Start it in an environment**

1. The GitHub roles first (above), then deploy: a push for staging, the production workflow for production. The smoke test says
   "Roadworks: made ... last heard from Street Manager: never".
2. The address to give is `https://<domain of the site>/street-manager`. Their form refuses Amazon's own address (403, tried 2026-12-22), so the site
   passes that path to the receiver, without the password. The first time in an environment: put the host of `ReceiverUrl` in `roadworksReceiver` in
   `infra/config.ts` and deploy again. It changes only if the roadworks stack is made anew. `aws cloudformation describe-stacks --stack-name motorway-signs-<env>-roadworks --query "Stacks[0].Outputs[0].OutputValue" --output text`.
3. Michael signs up for the open data with that address, for permits only: https://www.manage-roadworks.service.gov.uk/open-data-onboarding
   (not the "Registration" page of their docs: that account is only for highway authorities, utilities and their contractors).
   It asks for a name, an organisation, an email address and a telephone number. Our receiver confirms the subscription by itself; the link in it
   lapses after 3 days. The log of `roadworks-receive` says `"outcome":"confirmed"`.
4. Fill the gap. Works begun before the subscription are missing until the archive of that month is in (out on the 1st of the next, about 1 GB):

       curl --fail --create-dirs -o ~/.cache/street-manager/permit-2026-12.zip https://opendata.manage-roadworks.service.gov.uk/permit/2026/12.zip
       npm run roadworks -- fill staging ~/.cache/street-manager/permit-2026-11.zip ~/.cache/street-manager/permit-2026-12.zip

   It needs `aws login`. It can run at any time and more than once: it never replaces anything newer, and the months can come in any order. Reading a month takes half a
   minute, writing it some minutes (about 200,000 small writes).

**Silent.** Compare with the log of `roadworks-receive`. Nothing there: the subscription has gone, so sign up again (step 3), then fill the gap (step 4). Only `refused`:
the line says why; "another topic" or "a certificate from elsewhere" after a change on their side is a change in `src/roadworks/sns.ts`.

**Dead letters.** After a fix, send them back: `aws sqs start-message-move-task --source-arn <arn of motorway-signs-<env>-roadworks-dead>`. They are kept 14 days. Old ones do no harm.

**Somebody floods the address.** It has 20 places of its own, so the signs go on. To close it: `roadworks: false` and no `roadworksReceiver`, deploy, and delete the stack by hand; its table stays.

**On the home preview.** `npm run roadworks -- preview <zip>` makes the works at the end of a month as if it were now; then `npm run home-preview`.

## Switch production collection on or off

ON since 2026-12-18: National Highways said it is fine "for now" (Michael, 2026-12-18; their exact wording is not
in the repo yet). If they take it back: switch off as below, and ask them whether the kept history (`raw/signs/`,
`raw/closures-*/` in the raw bucket, the state and sources tables) has to go too.

While collecting, the nightly checks (03:00 signs, 03:10 closures, 03:20 speed limits) read the copy the collector kept a minute before
instead of asking National Highways: with the collector's 5 to 7 calls, their own 5 and 4 would go over the key's 10 a
minute. "No copy under raw/... in the last N minutes" in their log means the collector stopped.

How it was switched on (and, the other way round, how to switch off for good):

1. Settle the 03:00 clash (done 2026-12-18: the checks read the kept copies, above).
2. Set `scheduleEnabled: true` for production in `infra/config.ts`, and change the five tests that expect it off, in
   `test/infra/config.test.ts`, `test/infra/pipeline-stack.test.ts` and `test/scripts/smoke.test.ts`. Push, then run
   the production workflow. This also arms the two collector alarms.

Off for good: the same the other way round.

Off right now, or a short pause (`ENABLED` puts it back):

    schedule() {  # schedule staging|production ENABLED|DISABLED
      aws scheduler get-schedule --name "motorway-signs-$1-collect" |
        jq --arg s "$2" '{Name, GroupName, ScheduleExpression, ScheduleExpressionTimezone, Description,
          FlexibleTimeWindow, Target, State: $s} | with_entries(select(.value != null))' > /tmp/schedule.json &&
        aws scheduler update-schedule --cli-input-json file:///tmp/schedule.json > /dev/null &&
        aws scheduler get-schedule --name "motorway-signs-$1-collect" --query State --output text
    }
    schedule staging DISABLED

A deploy does not undo this unless the schedule itself changed, so put it back by hand. `stale` goes off
after about 10 to 20 minutes of pause.

## Restore the current state from the raw snapshots

For a wrong or emptied state table; for a deleted one, do the next section first. The raw snapshots are the record; the state can always be rebuilt.

1. Pause the schedule (above), wait two minutes, and check in the log that the runs have stopped. A run that overlaps
   the rebuild can leave a mix of signs that looks finished. Do not push to `master` until step 3: the staging smoke
   test runs the collector too.
2. Rebuild. It takes the newest snapshot at or before `--at` (UTC `Z` or an offset), up to 7 days back, shows the
   target and asks you to type the table name:

       npx tsx scripts/rebuild-state.ts --bucket <raw bucket> --table motorway-signs-staging-state --at 2026-12-15T21:44:00Z

3. Switch the schedule back on.

If the rebuild dies half way, run it again; the collector would also repair the state on its next run.
If the raw snapshots themselves are gone: the bucket keeps deleted and overwritten objects for 30 days as old versions.

### If the table itself was deleted

A deploy does not bring it back, because CloudFormation sees no change. Pause the schedule, then make it again under
the same name (the settings are those of `infra/data-stack.ts`), and rebuild as above:

    T=motorway-signs-staging-state
    aws dynamodb create-table --table-name $T --billing-mode PAY_PER_REQUEST \
      --attribute-definitions AttributeName=pk,AttributeType=S --key-schema AttributeName=pk,KeyType=HASH \
      --tags Key=project,Value=motorway-signs Key=env,Value=staging
    aws dynamodb wait table-exists --table-name $T
    aws dynamodb update-continuous-backups --table-name $T \
      --point-in-time-recovery-specification PointInTimeRecoveryEnabled=true

## Drills

| Date | Drill | Result |
|---|---|---|
| 2026-12-15 | Staging captures hidden, 21:20 to 21:40 UTC | `collector-errors` fired after 3 minutes and cleared 4 minutes after the fix; `stale` fired after 20 and cleared after 7. Emails arrived. |
| 2026-12-15 | Staging table emptied and rebuilt from `raw/signs/2026/12/15/2144.json.gz` | 3,890 signs in 6.7 s, every one identical to the snapshot. Schedule paused 21:53:25 to 21:54:51 UTC. |
| 2026-12-15 | Deleted table: the commands above on a temporary table, `motorway-signs-restore-drill`, since deleted | 3,890 signs in 6.8 s, same key and billing settings as the real table. The real table was not deleted. |
| 2026-12-16 | Staging floods schedule off from 11:22 UTC, last good run 11:21 | `sources-late` fired at 12:38 UTC and the log named `floods` only; the email arrived. Schedule back on at 12:38, floods ran by itself at 12:45, cleared at 12:54. |
| 2026-12-17 | One message sent straight to `motorway-signs-staging-traffic-dead` at 17:46:33 UTC | `traffic-dead-letters` fired at 17:50:12 (3 min 39 s); queue purged 17:50:20; cleared 17:58:05. Both emails arrived. The reader wrote `traffic.json` every minute throughout. |
| 2026-12-18 | One message sent straight to `motorway-signs-staging-issues-dead` at 09:37:12 UTC | `issues-dead-letters` fired at 09:43:49 (6 min 37 s); queue purged 09:44:07; cleared 09:50:49. Both emails arrived. The reader ran at least every 15 minutes throughout (schedule at :11, :26, :41, :56 plus pipe runs). |
| 2026-12-20 | Production's history of 2026-12-19 (72 files: replay, spans, coverage) deleted, then `npm run history -- remake` | Back after 2 min 38 s, all 72 files identical byte for byte. The page had no pictures of that day meanwhile. |
| 2026-12-20 | Staging's history schedule off from 03:29 UTC | `history-late` fired at 04:55:55, 87 minutes after; schedule back on at 04:56:44; cleared 05:05:55. SNS took both messages. The hours missed were remade by hand: the job only makes this hour and the one before. |
| 2026-12-16 | Not a drill: staging `weather` late, `sources-late` 20:39 to 21:08 UTC | Open-Meteo timed out three times at 15:00 and at 18:00 (runs on the hour took 15 to 35 s, at other minutes 0.6 s); 21:00 got through. Weather now runs at 7 and 37 minutes past. Found in the 24-hour check of 2026-12-17. |
