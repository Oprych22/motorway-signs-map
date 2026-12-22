# Motorway signs: design notes

Status: approved by Michael 2026-12-16 (concept 2026-12-14, spec section 5)
Staging: https://signs-staging.bromputers.co.uk (password, user `signs`; since 2026-12-17). The :8121 preview is stopped.
Repo: ~/code/fullworkingprojectbrains  Deploy: own CDK stack (stage 2, Task 4)

## Subject (Step 0)

Every electronic sign on England's motorways, on a map, with what it says. People come out of curiosity or before a
drive. In under a minute they should see where signs are lit, zoom in on a place they know, and read a board.
Its world: the printed road atlas, white on blue motorway signs, black junction boxes, and amber lamps in black housings.

## Sources

| Rank | Source | Date | Used for |
|---|---|---|---|
| 1 | Spec `docs/superpowers/specs/2026-12-16-stage-2-live-map-design.md`, section 5 | 2026-12-16 | overrides everything below |
| 2 | Prototype `spikes/page-prototypes/index.html` | 2026-12-14 | the look and the night colours, not the code |
| 3 | Design log entry "the road atlas" | 2026-12-14 | concept, palette, type |

## Givens

- Credits, word for word: "Powered by National Highways' Transport Data Feeds"; "© OpenStreetMap contributors", linked;
  "Website built and run by Bromputers", linked.
- "Recorded signs, not live" whenever the data is a recording. It cannot be closed.
- Nothing from third parties, no tracking. The name is "Motorway signs" (Michael, 2026-12-19).

## Concept: "the road atlas"

A printed road atlas page that happens to be live: the roads are ink on paper, and only the signs give light.

## Colour

Tokens for the page are in `web/src/page.css`, for the map in `web/src/map/style.ts`. Contrast measured 2026-12-16.

| Token | Day | Night | Role | Contrast, day | Contrast, night |
|---|---|---|---|---|---|
| paper, England | #F3F0E6 | #121A26 page, #1A2433 land | background | | |
| elsewhere | #E7E3D6 | #151E2A | Wales, Scotland, Ireland | | |
| sea | #CFE2E8 | #0D1520 | background | | |
| sky | #DCE4EA | #1C2633 | behind the board in the close-up; no text on it | | |
| coast | #9FB8C2 | #2E3D52 | coast and border line | | |
| panel | #FBFAF5 | #18222F | buttons, speed check | | |
| ink | #1B1E24 | #E8ECF2 | text, place names | 14.6:1 on land, 12.5:1 on sea | 13.2:1 on land, 15.5:1 on sea |
| muted | #555B66 | #A6B0BE | footer text | 6.0:1 | 8.0:1 |
| link | #1F4E9C | #6F9BE6 | links | 7.0:1 | 6.3:1 |
| motorway | #1F4E9C | #6F9BE6 | roads; the day blue is also the top bar | 7.0:1 | 5.6:1 |
| A road, trunk | #2E7D4F | #5FB98A | roads | 4.4:1 | 6.5:1 |
| A road, primary | #B07A4A | #9C8466 | roads | 3.2:1 | 4.4:1 |
| B road | #B3A78C | #5F6978 | background from zoom 11, the quietest on purpose: nothing on the map depends on it | 2.1:1 | 2.8:1 |
| casing | #FFFFFF | #0D1520 | edge of the roads | | |
| trouble band | #C8102E | #E8394F | trouble read from the signs, beside the carriageway: solid queue, dashed slow, hatched closed | 5.2:1 on land | 3.8:1 on land |
| stale band | #6E747A | #8A939D | hatched, all bands when the traffic is over 5 minutes behind the signs | 4.1:1 on land | 5.0:1 on land |

The same in both versions, like painted metal: motorway plate white on #1F4E9C 8.0:1; A-road plate white on #2E7D4F
5.1:1; primary plate #1B1E24 on white 16.7:1; junction box white on #1B1E24 16.7:1; sign face #111111 with amber
#FFB21E 10.5:1; marker rim #8A939D, 5.0:1 on night land. Alert red #C8102E is for trouble only, as an edge or a band, never as
text. By night the bands use a lighter red, #E8394F, as the motorway blue lightens: #C8102E is only 2.7:1 on night land
(measured 2026-12-17). Band look: chosen by Michael on the home preview, 2026-12-17 (look "d"), see "On the map".

Issues (stage 3b, measured 2026-12-17). Weather and flood symbols are a 20 px ink drawing on a panel disc with an ink rim,
left of travel from zoom 8, joined to the road by a 12 px dotted leader: ink on the disc 16.0:1 day, 13.2:1 night; ink
rim on land 14.6:1 day, 13.2:1 night; a late source's grey 4.5:1 day, 5.0:1 night. Water is the one new colour: the flood
symbol #2C557C on #DCE8F2 6.3:1 by day, #9DBFE0 on #24364C 6.4:1 by night. Flood-warning areas lie under the roads as a
#5B8DBE hatch (3.1:1 on day land, 4.5:1 on night land) inside a #3E6F9E / #7FA6CF outline (4.6:1 day, 6.1:1 night); the
outline carries the edge, the hatch only fills. A closure in force is the trouble band's red hatch. Symbols always show
(they do not compete with the sign markers for room). Chosen by Michael on the home preview, 2026-12-17: symbols, size,
leaders and the water hatch as they are, day and night ("this looks good").

## Type

Overpass only: it descends from the lettering of American road signs, made to be read at speed, and stays clear when small. Page: 400, 600 and 800 from @fontsource. Map: SemiBold, from our own glyph files. Sentence case everywhere.

## Layout

```
DESKTOP                                         PHONE
+---------------------------------------------+  +-----------------+
| [::] Motorway signs [Recorded..] Updated  ☾ |  | Motorway Upd ≡ ☾|
+------------------------------+--------------+  +-----------------+
|                              | 273 signs lit|  |                 |
|      map                     | [LED board]  |  |     map     [+] |
|                              | M6 southb... |  |             [-] |
|                         [+]  | [LED board]  |  |-----  ===  -----|
|                         [-]  | M1 northb... |  | 1,032 signs lit |
+------------------------------+--------------+  +-----------------+
| credits                              credit |  | credits         |
+---------------------------------------------+  +-----------------+

A SIGN IS OPEN
+------------------------------+--------------+  +-----------------+
|      map        [#] framed   | 273 signs lit|  |   map [#]   [+] |
|+------------------+          | [LED board]  |  |             [-] |
||==[ LED  BOARD ]==|          | M6 southb... |  |-----------------|
|| M6 southbound    |     [+]  | [LED board]  |  |=[ LED BOARD ]===|
|| Between J6 and J5|     [-]  | M1 northb... |  | M6 southbound   |
|| Set at 15:47    x|          |              |  | Set at 15:47   x|
+------------------------------+--------------+  +-----------------+
```

**The list**
- A column of 17rem from 64rem wide (or 48rem in landscape), at every width above (Michael 2026-12-17: "much smaller", so the
  map gets the room; it was 25rem and 32.5rem). Below that a sheet over the map with three
  positions: closed (heading only), half and full. It drags; the handle is also a button, and the arrow keys work on it.
- To zoom 8 the 20 newest messages in England without journey times; from zoom 8 the lit signs in view, nearest the centre
  first, 50 at most.
- Boards keep the size their sign really has, at 2 screen pixels a dot at every width (whole canvas pixels, so they are sharp
  and differ in width). One too wide for the room shrinks to fit. A message that does not fit gets a larger board; nothing is cut.
- A board that changes while in view is dark for 300 ms, then shows the new words. With reduced motion it swaps at once.
- Every symbol code is drawn as the same triangle, because what the codes look like is not known.
- Every board is a button that opens its sign. The focus stays with a sign that moves in the list.
- The handle takes a movement under 10 px as a tap.
- Day or night follows the system until the visitor picks one; the choice is kept in their browser.

**On the map**
- To zoom 8: an amber light in a black housing for each lit sign. They hide rather than touch.
- From zoom 8: a marker 14 px to the left of travel, its long side along the road; amber when lit, dark when blank. To zoom 13
  they hide rather than touch, lit ones winning; from there all show. From zoom 14 marker and distance grow to 1.6 times.
- The first view fills the width on phones: city names start at zoom 5, and a screen 360 wide opens at 5.0. At 320 it opens
  just below, without names.
- Road number plates from zoom 7 (motorways), 9.5 (trunk), 11.5 (primary) and 13 (B roads, the same white plate). Junction boxes from 9, one for each junction.
- Who gets the room first: cities (the largest before the rest), motorway numbers, junctions, towns, A-road numbers, signs.
- Motorway numbers come every 250 px to zoom 9 and every 400 px from zoom 10, other road numbers every 360 px.
- Trouble read from the signs (stage 3a): red bands, solid for a queue, dashed for slow (dash 3, gap 1.5 band widths),
  hatched for closed; grey hatched for all when the traffic is over 5 minutes behind the signs. Only trouble is drawn; a
  road without warnings keeps its blue. Under the signs and labels, above the roads.
- Zoomed out, to zoom 8.5, the band lies on the motorway itself, wider than the road (4 px at zoom 5, 5.5 at 8), over both
  carriageways. From zoom 9.5 it moves beside its own carriageway, left of travel like the markers, between the road's
  edge (plus 1 px) and the markers: 4.5 px at 9.5, 5 at 11, 7.5 at 14, 11 at 17. Michael, 2026-12-17, picking this over
  thinner bands that stay beside the road: "I NEED to see where the traffic is, it's the main purpose of the site". Tried
  and set aside the same day: bands beside the road at every zoom in three widths (thin, medium, bold); far out they
  hid under the lights.

**The close-up**
- An inset in the bottom left corner of the map, as an atlas has its town plans: 24rem at every wide width (was 40rem and
  48rem until stage 3a). On small
  screens it takes the place of the list, and on a page without a map it stands above the list. No map, same close-up.
- The board hangs on a lattice girder that runs on past both edges, under a plain sky. At most 3 screen pixels a dot, smaller
  only where it does not fit; whole canvas pixels, so signs differ in size here too. A blank sign shows its dark board.
- Road and direction as the heading, then the place, then "Set at 15:47" in UK time, with the date when that was not today and the
  year when it was not this one. Or "This sign is blank", without a time. Or only "This sign is no longer in the feed".
- It follows new data at once, also while the map moves or is gone, and never closes by itself. A change is read out.
- On the map the sign gets a black and white frame, drawn above everything. Not amber: that is for light.
- The map moves only if the sign would be under the close-up or outside the map. It zooms in only for a link with a sign and no place.
- Opening a sign is one step back in the browser, however many are opened in a row, also after a link with a sign. The focus goes to the close-up, then back.
- With a mouse, a small card beside the marker shows its board. A finger may miss a marker by 22 px.
- With the keyboard on the map, the same card shows the sign nearest the middle of what can be seen, lit or blank, at most 75 px
  away: the one that Enter opens. Nothing else marks the middle.

**The stretch card** (stage 3a)
- A click or tap on a band opens it in the close-up's place, with the same behaviour: one step back, the focus goes to it
  and back, Escape and the close button ("Close this stretch") close it. A marker under the finger wins over a band;
  where bands of both carriageways lie together, the worst trouble wins.
- Heading "M25 anti-clockwise, J7 to J5" from the stretch id, then a swatch drawn like the band (solid, dashed, hatched,
  in the band red) and "Queue", "Slow traffic" or "Closed"; then who says so: "4 signs here, named on 8 more, since
  15:32" (UK time, the date when not today), or "Named on 8 signs", or "No sign warns of it: read from journey times".
- Up to 4 boards of the signs on it (else of those naming it, else of those with roadworks or weather), at 2 screen pixels
  a dot like the list, then "and N more". Then "About 23 mph, from journey times at 15:47" when known, and for a hold-up
  "Named on 66 signs across England" with a black "Show" button.
- Without trouble: "No warnings on the signs here" and "Checked at 15:50", and the speed if known.
- With a history, and not in a replay: "Busier than usual: queued on 1 of the last 5 Mondays at 17:00" in 600 weight (or "Usual for", "Quieter
  than usual"; nothing when it cannot be said), then the link "When it usually queues" to its week on the Problem areas page.
- Link `#stretch=M25%2Fanti-clockwise%2FJ7-J5`; without a place in it, the map fits the stretch above the card.
- New data that changes nothing leaves the card alone, so a focused button keeps the focus.

**The stretch card, other sources** (stage 3b, spec 5.2)
- The worst leads, wherever it came from. A closure in force (unless the signs say closed too): hatched swatch and
  "Closed 21:00 to 06:00" in bold, the closure's own words, then "National Highways closures" small and muted; under a
  rule, "Signs: no warnings on the signs here, checked at 22:09" or "Signs: queue" with its swatch and who says so.
  Otherwise the card reads as in 3a.
- "Also here now" (small capitals, muted, above a rule): every other issue in force: "Gusts up to 55 mph at 22:00,
  forecast" / "Open-Meteo"; "Flood alert: River Kennet at Theale" / "Environment Agency"; "Closed. Due now, 21:00 to
  06:00, not yet confirmed" for a planned closure in its window.
- "Coming up, next 12 hours": soonest first, "Gusts up to 60 mph from 03:00, forecast", "Lane closures 06:00 to 09:30";
  no part when nothing is coming.
- Times in UK time; a day ("Fri 21:00 to Sat 06:00") only when more than 12 hours away and not today, and an overnight end
  takes no day after a start without one; further than 6 days, the date.
- A late source's lines are muted and its source line says "late, last read 14:30"; staging's closures say "replayed
  from 15 December".
- A tap on a weather or flood symbol opens the card too: a marker beats a band, a band beats a symbol.

**Speed limits** (stage 5)
- On the stretch card, after what the signs say: "40 mph limit, on the signs since 20:13" or "50 mph limit, roadworks" in 600 weight, "40 mph
  advisory limit" when it is, "on part of this stretch" when it covers under 90%, then "Follow the signs on the road." in the muted grey. The
  lowest mandatory one; an advisory one has its own line, after it, only when it is lower. Nothing when none is known, when its source is late (the page checks that itself), in a replay, or where the
  stretch is closed; never "no limit", as we cannot know that.
- On the map from zoom 12, mandatory limits only, as a number cannot say "advisory": the bare number, SemiBold, 13 px growing to 17 at zoom 17, in the ink and halo of the place names (14.6:1 day,
  13.2:1 night), left of travel outside the sign markers (2.4 letter heights from the road). Only along the part with the limit, two for every 3 km and at least one, off the middle, where
  the weather symbol stands. It gives way to names, plates, junctions and signs. No red ring, plate or disc: it is not the sign
  and must not be taken for one. A tap opens the card; a marker, band and symbol win over it.

**Now on the roads** (stage 3b, spec 5.3)
- Far out (under zoom 8) and with no ripple, after the biggest hold-ups and above the newest messages: a muted small-caps
  "Now on the roads" under a rule, then one line a kind with something in it: "Closed: 14 stretches" (with the
  hatched swatch), "Floods: 4 stretches", then the weather in its order (snow, ice risk, fog, strong gusts, heavy rain),
  each with its source to the right, small and muted. Floods count every stretch with a flood now; weather counts a
  stretch under its worst kind only, as its symbol.
- Each line is a button: it fits the map to its stretches (and the flood areas, for floods), above the sheet. It does not
  fade the rest; that is the ripple's.
- A late source's line is muted and says "late, last read 14:30"; staging's closures say "replayed from 15 December".
- A flood whose area could not be had yet (a failed or postponed fetch) is on no stretch, but the floods line still
  counts it: "Floods: 4 stretches, 1 area not drawn", or "Floods: 2 areas not drawn".

**The ripple** (stage 3a)
- "Show" on a stretch card, "Show the hold-up" under the board of a sign that names one (same black button), or a row of
  "Biggest hold-ups now" starts it. Every other band and sign drops to 20% opacity; the hold-up's bands stay full, and the
  signs naming it or standing on it get the black and white frame of a picked sign (lights far out, markers close up).
  The map fits them all above the panel (no animation with reduced motion).
- The panel shows the card of the stretch where the hold-up starts, without the "Show" button. The list's heading is
  "Named on 66 signs across England" and it holds their boards, nearest the hold-up's start first.
- Escape, the close button or Back end it; it is one step in the browser's history in place of the sign or stretch open.
- Link `#holdup=` with any stretch id of the hold-up. One that has cleared opens that stretch's card with "This hold-up has
  cleared" first; an id that is not in the road network is left out of the address.
- **Biggest hold-ups now**: at country zoom, with any hold-ups, the list's heading; up to 5 rows above the newest messages,
  named on the most signs first. Each row is a button: the road plate and "anti-clockwise, J8 to J5" (600 weight), under
  it the trouble swatch and "Queue, named on 12 signs" in the muted grey.

**The way round a closed stretch** (stage 5)
- On the live card of a closed stretch, after who says so and before the boards. With a route that may be shown (the rule and its
  reasons: `src/diversions/decide.ts`): the small heading "Diversion"; "National Highways' emergency diversion for this stretch" (or "for all
  of the closed road, J34 to J32"); "About 11 miles, from J18 to J17" (the data names no roads on the way, so neither does the card); the symbol to follow, drawn at 2rem in the text colour as on the yellow patches beside the road, with
  its name in words; "Not for heavy goods vehicles" and "Limits on the way: 4.7 m high" where the data says so, never that a route is
  suitable; "It may not be in use. Follow the signs on the road."; the black button "Show the route on the map" / "Hide the route", which
  keeps the focus; "Route last changed 20 November 2026" in the muted grey.
- A speed limit on the same card comes below this, and "Follow the signs on the road." stands on a card once.
- Any other closed stretch, and while the route is on its way or cannot be read: only "Follow the signs on the road."
- The route is a dashed line in the text colour (day `#1B1E24`, night `#E8ECF2`), 4 wide, on an edge of the panel colour 7 wide (`#FBFAF5`,
  `#121A26`; 16.0 and 14.7 to 1). Not red or amber: it is neither trouble nor light. Over the roads, under the bands, names and signs: trouble is never hidden.
- "Show" fits the route and the closed road beside the card; on a phone the card shrinks to 45% of the height and scrolls. The route goes with
  its card, when the road opens, when a planned closure begins, and when the signs are late. Never in a replay.
- Credit at the end of the card's route, where the data shows, and on the About page, in the words the publisher asks for: Ordnance Survey, Crown
  copyright, licence number, Open Government Licence. Not in the footer: on a phone it took four lines from the map.

**Refuge areas and emergency telephones** (stage 5)
- An atlas prints its small marks in one quiet ink, and so does this: #555B66 on #FBFAF5 by day (6.5:1), #A6B0BE on #18222F by night (7.3:1), the
  muted tone of the page. No colour of their own: traffic is what is seen first. 12 px, growing close in as the markers do.
- A refuge area is its bay as a plan shows it, the open side on the road. A phone is a handset, upright in a small box.
- Refuge areas and phones from zoom 12, in the row of the sign markers but 17 px out, so that a band does not lie over them. Under everything: to zoom 15
  one that finds no room beside a sign, a label or a refuge area is left out; from there all show. With a phone every mile that is one every 136 px at zoom 12.
- A phone within 20 m of a refuge area on the same carriageway is part of it (206 of them): one symbol, "Emergency refuge area and telephone", with the phone's
  line on its card. The phone's own link opens that card.
- A link finds the nearest of its kind within 30 m, as the data can move a metre when it is read again. With none there the map opens at that place.
- No bus stops, though National Highways has them: nearly all are on bridges and in side streets, so on a map of motorways they mislead.
- A tap opens a card in the close-up's place: what it is, where in National Highways' words, one line, and the day it was read. A phone's line is
  "We cannot tell whether it works.", as the data says the same of every phone. The open one gets the black and white frame. Link: `#feature=phone/52.51249/-1.86681`.
- What wins under a finger: a sign, then one that the finger is on, then a band or a weather symbol, then one near. From zoom 14 the nearest of sign and symbol,
  also for Enter on the map.
- The switch is the first line of the list from zoom 12, "Refuge areas and phones", each with its symbol, so it is the key too. On by default, kept in the browser.

**Local roadworks** (2026-12-22)
- The same quiet ink as refuge areas and phones, and nothing red: they are not motorway trouble. From zoom 12, 12 px, growing as the markers do, on the spot itself and
  upright. Lowest of all symbols, so a mark never takes the place of a sign, a phone or a name; to zoom 15 one without room is left out, road closures last.
- One drawing for each way of holding drivers up, taken from what stands in the street: a no-entry disc (closed), three lights in a box, a disc on a pole (stop and go
  boards), two lanes of which one ends in a bar.
- The switch under that of the refuge areas is the key: "Local roadworks: closed, lights, stop and go, lane closed". On by default, kept in the browser, away in a replay.
- The card: "Road closed for works", street and town, whose works, since when and until when. Past the last day: "They may have ended: nobody has reported it."
  Street Manager writes in capitals; the page writes names as people do. Link: `#roadwork=52.5_-2/GP00741185620-02`.
- The map draws roads down to B roads, so a mark on a small street stands on empty ground. The card names the street. Michael is happy with that (2026-12-22).

**The time bar** (stage 4)

An atlas page has a scale bar at its foot, in black and white blocks. This one measures hours instead of miles.

```
WIDE: over the foot of the map, always there                 PHONE: behind the clock button, above the sheet
+-------------------------------------------------------+    +-------------------------+
| [>] [<] Fri 18 Dec [>]   _..|||.__..||||__////  17:42 |    | [>] [<] Fri 18 Dec [>]  |
|                          ##  ##  ##  ##  ##  ## [Back |    |     17:42  [Back to live]|
|                          0   3   6   9  12  15  to    |    |  _..|||.__..||||__////  |
|                                                 live] |    |  ##  ##  ##  ##  ##  ## |
+-------------------------------------------------------+    |  0    6    12    18     |
                                                             +-------------------------+
```

- One bar is one UK day, midnight to midnight, true to length: 23 or 25 blocks when the clocks change.
- The scale: a 5 px row of blocks, one an hour, ink and panel in turn. Above it how many stretches queued through the day, in the
  band's red, on one scale for all days so that a quiet day looks quiet. Grey hatch where nothing is known; blank what is still to come.
- The needle is an ink line over the full height, 0.75rem wide to the touch, with the time beside it in 600 weight, tabular figures. To 480 px
  wide the time stands under the day, so that all of it stays on one line.
- Live: the needle stands at the newest moment and the time reads "Live". Play starts the day from its beginning.
- Replay: the top bar turns from motorway blue to sign black, with "Replay, not live: Fri 18 Dec, 17:42" in amber on it, and "Back to
  live" is in the bar. Nothing else on the page is black, so it cannot pass for now.
- From one past moment to another, a band that comes or goes melts in or out over 250 ms, one step of playing, and a queue melts into slow
  traffic; bands that stay do not move (Michael, 2026-12-19: "a little smoother"). Nothing is made up in between: for a moment both
  can be seen. Signs switch at once, as real ones do. At once too: with reduced motion, and between the past and live.
- Loading: the time reads "Loading"; the map keeps the moment before. A gap, or a moment before the first: the nearest known one, and a
  line above the bar that says what is not known.
- On phones the clock button stands under the zoom buttons and goes while replaying, as the bar then stays. The bar lies above the
  sheet or the close-up, whichever is there; only the fully opened list covers it.

**The Problem areas page** (stage 4, `/problem-areas.html`)

An atlas has a page of tables at the back: the index of places and the mileage chart, a ruled grid with a number in every square. This page is
both. The list is the index, and the week of a stretch is the chart: 7 days by 24 hours, with the minutes of each hour printed in the square.

```
WIDE (from 64rem)                                              PHONE
+----------------------------------------------------------+   +------------------------+
| [::] Motorway signs   Map  Problem areas               ☾ |   | [::] Motorway signs  ☾ |
+----------------------------------------------------------+   |      Map               |
| Problem areas                                            |   +------------------------+
| From 18 days of signs, since 18 December 2026.           |   | Problem areas          |
| Early figures: one bad week still counts for a lot       |   | From 18 days of ...    |
|                                                          |   | Road [All roads  v]    |
| Road [All roads v]            | M25 anti-clockwise,      |   | Stretch         Queued |
| Stretch     Queued Times ..   | J13 to J12               |   | M25 anti-cl..  9 h 10  |
| M25 anti..  =====  9 h 10  12 | Queued 9 h 10 min a ...  |   | ==============         |
| M4 east..   ===    6 h 21  11 |     0  3  6  9 12 ...    |   |  | the week, opened |  |
| M602 ..     ==     6 h 17  10 | Mon ....||||....         |   |  | under its row    |  |
| ...                           | Tue ..                   |   | M4 eastbound.. 6 h 21  |
| [Show more]                   | [Replay the longest] map |   | ...                    |
+----------------------------------------------------------+   +------------------------+
```

- The list: a table in the order of hours queued. Under each name lies the queue band of the map, solid red, its length the hours queued against
  the first row of all. 25 rows, then "Show more" for 25 more. On phones only the name and the hours, from 84rem also times and longest, from 100rem all; the opened week says all of it in a sentence.
- Wide, the list and the week stand side by side and the first row is open, so the right side is never empty; the week stays in view. On phones a
  row opens its week beneath itself. A stretch from a link that is not among the rows shown stands above the list.
- The week: hours across under a scale of black and white blocks, as on the time bar; days down. Six steps: nothing (paper), then under 5, under 15,
  under 30, under 45 and up to 60 minutes of the hour on average. Grey hatch where nothing is known yet. In squares of 1.5rem and more the minutes are printed.
- One square is always picked, at first the one with the most queueing, and the line under the grid says it in words. Mouse, finger and arrow keys
  pick another.
- The page scrolls as a page does; only the map page fills the screen. Full width to 100rem; text keeps its measure.

| Step | Day, on #FBFAF5 | Number in it | Night, on #18222F | Number in it |
|---|---|---|---|---|
| under 5 min | #F3D5D5, 1.3:1 | ink 12.2:1 | #462736, 1.2:1 | ink 11.0:1 |
| under 15 | #E9A6AD, 1.9:1 | ink 8.4:1 | #762C3D, 1.7:1 | ink 8.1:1 |
| under 30 | #DC6E7E, 3.1:1 | ink 5.2:1 | #AE3346, 2.6:1 | ink 5.3:1 |
| under 45 | #C8102E, 5.6:1 | white 5.9:1 | #ED6172, 5.0:1 | #111111 5.9:1 |
| to 60 | #721729, 10.8:1 | white 11.2:1 | #F6B4BC, 9.3:1 | #111111 10.9:1 |

Measured 2026-12-18. The two lightest are under 3:1 on purpose: little queueing should look like little, and the number and the line in words say it too.

**About, and the page for a missing address** (launch, `/about.html` and `/404.html`)

- The words at the front of an atlas: what it is, the key, the sources, what is missing. Wide, the questions stand beside them; on phones they
  follow. Text keeps its measure of 44rem. The key draws the bands as the map does.
- The one thing in a box is the warning not to use it while driving, white on sign black: 18.9:1. Not amber, which is for light.
- Both pages are complete without JavaScript. The map page then says in words what the map is, in place of the empty map.

**The top bar**

- One line at every width from 320 px (Michael, 2026-12-20, on his phone, 571 px wide: "too thick, all needs to fit in one line").
  To 35rem the pages are behind a menu button; to 42rem the links leave out the page one is on; the mark goes at 26rem.
- Only a warning takes a second line there: recorded signs, signs out of date, offline, old traffic, the moment of a replay.
- Without JavaScript the links stay in the bar, as the button could not open.
- The picture for shared links is the map itself at 1200 by 630, with the name in the top bar and one real board.

## The one bold thing

The amber: lights on the map and LED boards in the list and the close-up. Beyond those only the two warnings in the top bar use it,
"Recorded signs, not live" and "Replay, not live"; the first also stands on the Problem areas page when its figures come from a recording.

## Self-check: would I do this for any map?

No. A usual live map is dark with coloured dots. This one is paper, with British road colours, junction boxes as in a glovebox
atlas, and markers that stand on the hard shoulder side of their own carriageway.

## Ambition tier

Considered. The effort goes into smoothness: few layers, everything drawn by the graphics chip, no decoration that moves.

## Reference

British glovebox road atlases: blue motorways and green trunk roads with a white casing, white on black junction numbers.

## What the client edits

Nothing.

## Tried and rejected

- 2026-12-14 "Control room wall", a dark direction: not picked.
- 2026-12-16 Boards drawn on the map: they cover the roads. Boards belong in the list and the close-up.
- 2026-12-16 Sign markers placed before labels: the M25 lost its number and most of its junction numbers. Labels go first.
- 2026-12-16 Motorway numbers after junctions and towns: at zoom 9 there was no room left for a single one.
- 2026-12-16 Markers that stay 14 px out at every zoom: at zoom 17 some touched their road.
- 2026-12-16 Sharper than 2 dots a pixel: hardly visible, and the graphics chip pays for every dot.

## Open questions for the client

| Asked | Question | Default in use | Answer |
|---|---|---|---|
| 2026-12-16 | The Dartford Crossing (A282) is a trunk road, not a motorway. Green or blue? | green, as on OpenStreetMap | green for now (Michael, 2026-12-16) |
| 2026-12-14 | Name of the site | Motorway signs | Motorway signs (Michael, 2026-12-19) |

## Changelog

- 2026-12-16 map page: roads, lights, markers, night version, speed check
- 2026-12-16 motorway numbers go before junctions and towns; a plain message in browsers older than Chrome 100, Firefox 114 and Safari 15.4
- 2026-12-16 list with LED boards, live updates and their age, theme button, sheet on phones
- 2026-12-16 close-up of a sign on its gantry, frame and hover card on the map, links to a place and a sign; rounder lamps on the boards
- 2026-12-17 stage 3a: smaller boards (17rem list, 24rem close-up); trouble bands, on the motorway far out and beside it
  close up (Michael's pick); the stretch card and its link; the ripple and biggest hold-ups (passed on his phone)
- 2026-12-17 stage 3b: closures in force as the red hatch; weather and flood symbols with dotted leaders; flood areas
  under the roads (Michael's yes on the home preview)
- 2026-12-17 stage 3b: the stretch card with "Also here now" and "Coming up"; "Now on the motorways" in the list; a long
  card scrolls and is reachable by keyboard; on staging
- 2026-12-16 signs on the map by keyboard
- 2026-12-16 browser tests; a message while the signs cannot be put on the map yet, beside the list and the zoom buttons; roads that did not
  load fill in later; no empty box in the header when offline; no "newest messages" over an empty list
- 2026-12-18 trunk-road green softens a little from zoom 13 to 16 (day #4E9A6C, night #4F9D77): close in it was too strong (Michael, on his preview)
- 2026-12-18 stage 4: the time bar, one UK day as an atlas scale in hours; the black top bar while replaying; "then" for "now"
  in the list. Waits for Michael's look on his phone
- 2026-12-18 stage 4: the Problem areas page, the index and mileage chart of an atlas; links between the two pages in the top bar.
  Waits for Michael's look
- 2026-12-19 stage 5: the emergency diversion on a closed stretch's card, its dashed route on the map, the Ordnance Survey credit
- 2026-12-19 stage 5: refuge areas and emergency telephones close in, with a switch. Waits for Michael's look
- 2026-12-19 launch: the About page, a page for a missing address, About in the navigation, words without JavaScript; the swatches of slow and
  closed are dashed and hatched again (a rule in page.css had made them all solid)
- 2026-12-19 stage 5: speed limits, a line on the stretch card and a plain number close in. Waits for Michael's look
- 2026-12-20 the top bar is one line on phones, with the pages behind a menu button on narrow ones
- 2026-12-22: the A14 has bands, cards and hold-ups like a motorway, in the same red and width; the road under them stays green, and so does its
  plate. "Now on the motorways" became "Now on the roads". Signs' closures older than 12 hours are no longer drawn.
- 2026-12-22: local roadworks close in, with a switch that is the key. Waits for Michael's look
