# Local roadworks (design and plan)

Status: Michael asked for it on 2026-12-22 and said "dive in" after the facts below, so Claude made the choices. "My call" marks each; he can overrule any.
It reverses the line in the first design that a general roadworks map is left to liveroad.app: here they are a quiet layer under the signs.

## 1. Goals, non-goals
- G1 Close in, the map shows the works on ordinary streets that hold drivers up now: closed roads, temporary lights, stop/go boards, closed lanes.
- G2 The first source that sends to us, instead of being asked: a public address, a check of who sends, a queue, a store that takes messages in any order.
- Not in it: works on pavements and verges, planned works, "give and take", the past (replay shows none), alerts, events (activities), section 58.
- Anti-goals: roadworks drowning the signs; works drawn that never started or ended long ago; the sign collector held up by a burst of messages.

## 2. Facts (Street Manager, Department for Transport; measured on the archive of November 2026)
- Push only: AWS SNS in eu-west-2 posts each event to our https address. Sign-up on GOV.UK needs a name, organisation, email, telephone number and that address.
  The confirmation link lives 3 days. No list of what is in progress now. Open Government Licence v3.0. England only.
- Archive: one zip a month, out on the 1st of the next: https://opendata.manage-roadworks.service.gov.uk/permit/2026/11.zip (1 GB).
- 1,028,446 permit messages in the month, up to 50,000 a day, 178 in the busiest second. Largest 21 KB. No event twice, no unreadable one.
- 526,144 of them matter (the rest are plans). At the end of the month about 7,700 works in progress hold drivers up, of 19,900.
- "In progress" is the state of the whole job, not of the permit: only with an actual start time has this permit begun.
- Of works that hold drivers up 90% end within 8 days, 95% within 14. About 1,000 of 7,700 are past their planned end, some by weeks: nobody reported the stop.
- Half of the starts are reported within 15 minutes, a tenth after 12 hours or more.

## 3. How
1. **Receiver** (Lambda with a function URL): checks topic, age and signature against Amazon's certificate, confirms our subscription to the permit topic, drops plans,
   puts the rest on a queue as it came. Own reserved concurrency, so a burst or an abuser cannot take the collector's. Not verified: 403. Queue down: 500, and SNS tries again.
2. **Queue**, with a dead-letter queue and an alarm.
3. **Store** (Lambda on the queue): one item a permit in DynamoDB. A message older than what is stored changes nothing, so order and repeats do not matter. An ended
   work stays as a marker for 45 days, so that an old start, or the archive, cannot bring it back.
4. **Publisher** (every 15 minutes): the works in progress into `live/roadworks/<cell>.json`, a cell being 1 degree by half a degree, and `index.json` that
   names them. Only cells that changed are written: writes are what costs.
5. **Page**: from zoom 12, a small mark in the quiet ink of the refuge areas; a card with street, control, who, since and planned end; a switch that is the key.
   A work is hidden 3 days after its planned end (my call). When the files are over 6 hours old nothing is drawn.
6. **Filling the gap**: `npm run roadworks -- fill <env> <zip>` puts an archive through the same code as the live messages. Subscribed in December,
   the archive of 1 January completes the picture. Until then works begun before the subscription are missing, and the About page says so.

## 4. Going live
Staging can subscribe to the real feed (their advice). Production stays off in `infra/config.ts` until Michael says so. Expected cost: under 2 USD a month for each environment
(my estimate: function calls, queue, about 0.5 million small writes, up to 130,000 file writes). Steps: RUNBOOK "Roadworks".

## 5. Tasks
1. Reading messages, places and names. 2. Signature. 3. Store, publisher, handlers. 4. Stack, alarms, smoke test. 5. Archive script. 6. Page. 7. Browser tests, docs, review.
