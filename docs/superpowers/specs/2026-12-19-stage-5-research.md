# Stage 5 research: the other National Highways services (2026-12-19)

Not a design and not approved: facts for the design. From two research agents (documentation, our code, the open data) and one count in
production's raw bucket. No call to National Highways' API was made for it. Points marked (agent) were not checked again.

## Speed Managed Areas (temporary speed limits)

- `GET https://api.data.nationalhighways.co.uk/sma/v1.0/speedManagedAreas?speedRestrictionType=planned|unplanned`, headers and `x-next` paging as
  for closures. For unplanned NH recommends `startDateTime` = 6 hours ago, `endDateTime` = now (agent). Never `modifiedSinceDateTime`: we take what is
  missing for ended.
- Limits are in km/h (64.3736 = 40 mph), mandatory or advisory; ended = 0 and `suspended`; covers only roads with working signs (agent).
- The closures parser and `nhPages` fit; `placeClosure` does not (it reads titles, which these lack): use road, direction and line (agent).
- Calls: signs 5 a minute (7 with retries), unplanned closures in odd minutes, planned at :30. Room for unplanned limits in even minutes but
  :30 and :44, planned ones at :44, without retries (agent).
- On the map: words in the panel first, a plain number later, no red ring (it reads as the legal sign), "follow the signs on the road".
- CALLED 2026-12-19, 22:32 and 22:36 UTC, key works. Unplanned: 487 records, one page, 69 active (60, 50, 40 and 30 mph); ids last. EVERY active one
  was past its end time (start + 15 minutes) and the end did not move: believe the status, never the end. Ask for 24 hours, as for closures.
  Planned: 82 records in 38 situations, 41 active, all mandatory.

## Diversion Routes

- Open ArcGIS service, no key, OGL v3 with the Ordnance Survey credit. Edited 2026-12-18. 2,449 closed stretches, 2,358 routes, 176 limit points (agent).
- 2,356 of the routes are for UNPLANNED closures; nearly all closures we show are planned. Do not put them beside planned ones (agent).
- 644 closed stretches match ours surely, on 622 of our 1,031 stretches; leave the rest out, do not guess (agent).
- Full unplanned closures in NH's feed are rare: production, 2026-12-18 11:17 to 12-19 22:27 UTC, 1,056 captures: 290 situations are lane
  closures, 6 are whole carriageways (M5, M1, M6), each there for 32 minutes at most.
- The M6 J33-J34 closure of 2026-12-19 is NOT among those 6, while signs said "M6 J33-J34 / CLOSED" from 02:36 UTC, also "CLOSED / DUE TO
  COLLISION", and M6/7756A "Diversion / follow [hc83]". So the SIGNS are the better trigger, and say which symbol to follow. The routes have a field `SignageSymbol` to check that against.
  Not checked: whether it was in the planned feed.
- DECIDED by Michael 2026-12-19: diversions appear when the signs say a stretch is closed.
- Symbols: the routes use eight (square, triangle, circle, diamond; solid or hollow) and "Other"; 375 routes have none. Signs on 18 and 19
  December showed two codes with "Diversion / follow": `[hc83]` (M6 northbound, J33-J34) and `[hc80]` (M6 southbound, J34-J32). The data has M6
  southbound J33-J32 as a hollow diamond, and NO route for J33-J34 northbound. So `hc80` may be the hollow diamond: one example, not proof.
  Do not translate codes until more closures agree; then also compare sign and data, and show no route where they differ.
- So the very closure that prompted this would have shown a route one way only. The card must be useful without one.
- Lorries: 85 routes for "all vehicles" have a limit of 18 t or less, or under 4.9 m; 13 have limits only as points. Show the strictest, never "suitable for HGVs" (agent).

## Road Limits and Features

- `GET .../rlf/v1.0/roadLimitsAndFeatures?limitOrFeatureType=emergencyTelephone|emergencyArea|busStop`, paging as above (agent).
- Refuge areas are also open without a key: 438, 17 KB gzipped, but last edited February 2025 (agent).
- One static file, loaded close in; not in the road tiles, which are rebuilt twice a year.
- CALLED 2026-12-19, key works: 438 refuge areas in one page, version 2026-12-15, with road and direction, so better than the open copy. Telephones:
  1,000 on the first page and more to come. Bus stops: 1,000 on the first page.

