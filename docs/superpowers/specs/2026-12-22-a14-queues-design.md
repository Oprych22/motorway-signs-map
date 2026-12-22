# Queues on the A14 (design)

Status: APPROVED by Michael 2026-12-22. The approach (A) was picked by him the same day.
Adds to `2026-12-17-stage-3a-reading-the-signs-design.md`. "My call" marks a choice Claude made; Michael can overrule any.

## 1. Why
The map shows queues on motorways only. The A14 is a major lorry route (M1/M6 to Felixstowe) with 131 signs, already collected, and
its boards say "Queue ahead" with nothing drawn on the road. It is the first step past motorways; other A roads follow.

## 2. Goals, non-goals, anti-goals
- G1 The A14 behaves like a motorway: bands, stretch card, speeds, hold-ups, planned closures, floods, weather, temporary limits,
  problem areas and replay.
- G2 Its history goes back to 2026-12-18, like the rest: the raw signs are kept, so it can be made again.
- G3 An old, forgotten "closed" sign no longer closes a road, on the A14 or on a motorway.
- Not in it: other A roads (next: A1, A20, A282, A2, whose places are named after roads, not junctions); emergency diversions on the
  A14; its refuge areas and phones; new weather points.
- Anti-goals: any motorway stretch that changes; a queue length the signs do not give; the A14 looking like a motorway (stays green).

## 3. Facts (trial of 2026-12-22, throwaway)
- OpenStreetMap numbers every A14 junction but J62. The motorway builder made 116 stretches, 412 km with both directions counted.
  All 1,031 motorway stretches kept their id, length and line; two short M11 ones, between J14 and the A14, are new.
- 101 of 131 signs found their stretch. 12 more are "between" two junctions but did not: 8 say J23-J24B where the map has J23-J24,
  3 skip a junction (J6-J4, J16-J13) and 1 is J62-J61. 18 stand within a junction or on a slip road, which no
  motorway sign gets a stretch for either.
- `data/stretches.json` goes from 100 to 108 KB packed. 446 of 451 related tests pass; the 5 others expect no A14 or list what is not placed.
- Live at 10:27 UTC: two A14 signs say "Queue ahead". Two others say "A14 J8-J3 / closed", set 2026-09-21. Queue and slow messages
  count for 12 hours (`STUCK_AFTER_MS`), closures without end: those two would hatch five stretches for months.

## 4. Approaches
- **A. The A14 through the motorway builder.** PICKED. Everything downstream works by stretch id and needs little change.
- B. All A roads now. About 170 more signs on about 40 roads, most with a few; every place name has to be found on the map first.
- C. A short red line ahead of any A-road sign. Quick, but the length would be made up.

## 5. How
1. **Extract** (`tools/roads/extract.py`): a list of numbered A roads, today only `A14`; its trunk ways and the slip roads that join
   them. A trunk way is two-way unless tagged one-way, unlike a motorway. It also reads only the points it needs: the present script
   was stopped at 4 GB of memory on this server.
2. **Names** (`src/network/place.ts`): one list of numbered A roads, used wherever a road name is read (signs, closures, limits).
3. **Signs that do not match a stretch** (`src/traffic/roads.ts`): when there is no stretch from X to Y but there is a run, the sign goes
   on the stretch of that run nearest to it. J24, J24A and J24B are one junction; the westbound end becomes J62. My call: the run rule
   is for motorways too, and the capture's snapshot shows exactly which signs move.
4. **Old closures** (`src/traffic/read.ts`): a sign's "closed" counts for 12 hours, like a queue. A closure that lasts longer still shows
   when National Highways' closures list has it, as that is drawn by itself.
5. **Diversions**: none for the A14, so its closed card says only to follow the signs. `data/diversions.json` stays as it is.
6. **History**: a new `RULES` date, then remade from 2026-12-18 on staging and production (RUNBOOK). Old replays then lose stale
   closures too.
7. **Page**: "Now on the motorways" becomes "Now on the roads"; the About and Problem areas pages say "motorways and the A14". The name of
   the site stays. Bands use the same widths and red.

## 6. Checks
- Tests first for each of 1 to 4: the two September signs draw nothing, "Queue / ahead" on an A14 sign draws from that sign on.
- A test that every motorway stretch is the same as before. At least 112 of the 131 A14 signs placed.
- `npm run check`, all browser tests, one new browser test with an A14 queue, and the speed check.
- Home preview for Michael's phone, a code review of the whole branch, then staging for a day before production.

## 7. Going live
Together with B roads. `aws login`, both tile uploads, merge and push (staging), history remade there, Michael's look, then production
on his word and its history remade. Not needed: new AWS parts, new permissions, or any more calls to National Highways.
