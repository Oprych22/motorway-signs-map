# Motorway signs

A public showcase website/service that pulls in live data (in the spirit of uktrainmap.vercel.app,
Flightradar24, MarineTraffic), built and run the way a real company would. State: open to everyone at signs.bromputers.co.uk since 2026-12-20 with every National Highways feed (stages 1 to 5); the forecast is next (docs/STATUS.md).

## Run and test

- Run: nothing to run locally; it is Lambdas. `ALERT_EMAIL=test@example.com npm run synth` builds the stacks.
- Test: `npm run check` (lint, types, tests); `npm run e2e:container` (the page in real browsers, RUNBOOK)
- Deploy: GitHub Actions: push to master goes to staging, production by hand.

## Where things are

- RUNBOOK.md: deploy, roll back, key, alarms, restore
- README.md: the public front page; docs/STATUS.md: state, known gaps, next step
- docs/superpowers/specs/ and plans/: the approved design doc and the stage plans
- src/: collector (parse, diff, sources, stores, Lambda handlers); infra/: CDK stacks; scripts/: smoke test, state restore
- Related: superpowers brainstorming → writing-plans flow; distinctive-frontend-design skill for the UI

## Rules for this project

- The point is architectural breadth AND depth done correctly: testing, auth, background processing,
  backups, IaC, CI/CD, monitoring. No shortcuts that a real company would not take, and no
  half-wired features added only so they can be listed.
- Production signs and closures are ON since 2026-12-18 (NH: "fine for now", Michael's word). The public production
  site has his word too (2026-12-19). Any other source needs his word first; floods, bank holidays and all National Highways services have it.
- The National Highways key is only in `.env` and SSM. Never in code, logs, commits or chat.

@~/code/bromputers-kit/templates/claude-md/aws.md

## Before ending a session

- Update docs/STATUS.md (state, known gaps, next step) for anything that changed.
- Once it has a URL: entry in ~/code/site-monitor/sites.yaml + `npm run sync:kuma` (+ `npm run check:cloud`).
- Commit. One task per session: finish it, write the state down, end the session.
