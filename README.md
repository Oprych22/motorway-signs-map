# Motorway signs

A live map of England's motorway signs: what every electronic sign says right now, with closures, floods, speed limits,
emergency diversions and the past hours to play back. **Live at [signs.bromputers.co.uk](https://signs.bromputers.co.uk).**

It is a personal project, built to run the way a company would run it: infrastructure as code, staging before
production, alarms, drills and a runbook. TypeScript throughout, on AWS.

## How it works

```
National Highways and other public feeds
   -> scheduled Lambdas      collect, compare with the last state, keep the raw answer      src/handlers, src/sources
   -> DynamoDB and S3        current state, changes, raw snapshots                          src/store
   -> jobs                   issues, traffic, hourly history                                src/issues, src/traffic, src/history
   -> static live files      published to S3, served by CloudFront                          src/live
   -> the page               WebGL map on its own map tiles, no third parties, no tracking  web
```

The page never calls an API of ours: it reads small files that the jobs publish, so visitors cost the collectors nothing.

| Part | Where |
|---|---|
| Stacks (data, pipeline, sources, history, site, budget, GitHub roles) | `infra/` |
| Reading the signs, placing closures on the road network, choosing diversions | `src/signs`, `src/issues`, `src/network`, `src/diversions` |
| The page | `web/`, with its design notes in [DESIGN.md](DESIGN.md) |
| Running, rolling back, restoring, alarms and drills | [RUNBOOK.md](RUNBOOK.md) |
| Design docs and plans, stage by stage | `docs/superpowers/` |
| State, known gaps and what comes next | [docs/STATUS.md](docs/STATUS.md) |

## Delivery

This is a copy without its history. The live site deploys from a private repository with these same workflows; here only the
checks and browser tests run.

- Every push to `master` runs lint, types, unit tests and browser tests, then deploys to staging, then runs a smoke test
  and browser tests on the real staging address ([ci.yml](.github/workflows/ci.yml)).
- Production is started by hand and refuses a commit that is not green on staging
  ([deploy-production.yml](.github/workflows/deploy-production.yml)).
- GitHub signs in to AWS with OIDC: no AWS keys are stored ([github-stack.ts](infra/github-stack.ts)). Actions are pinned by commit.
- Alarm and restore drills have been done and are recorded in the runbook.

## Run the checks

Needs Node (see `.nvmrc`), and Docker for the browser tests.

```bash
npm ci
npm run check           # lint, types, unit tests
npm run e2e:container   # the page in Chromium and WebKit, with saved signs; about 10 minutes
ALERT_EMAIL=test@example.com npm run synth   # build the stacks, no AWS account needed
```

## Known limits

- England's motorways and National Highways' roads only. Some stretches are missing from the road network
  (`data/network-gaps.md`), so signs and closures there cannot be placed; the Dartford Crossing is one.
- Staging and production share one AWS account, and their deploy roles are not a wall between them.
- Do not use it to plan a journey that matters: the data is passed on as it comes.

## How AI was used

Built in December 2026 with Claude Code, which wrote nearly all of the code. I chose what to build,
approved each design, decided what went to production and tested it on my own devices. Each stage had a written design and
plan first (`docs/superpowers/`), and reviews by a separate agent.

## Data

Powered by National Highways' Transport Data Feeds, used under
[their licence](https://developer.data.nationalhighways.co.uk/terms). Roads © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
The page's About section lists every source. No licence is given for reusing this code yet; ask if you would like to.
