# Spike: motorway signs map (throwaway)

Built 2026-12-14 in the brainstorm to feel out the idea. Not product code: no tests, frozen data.

- Live as a private artifact: https://claude.ai/artifact/13Xv7XmrCTcoGcxYLFLLyv
- `prep.py` turns a DVMS snapshot (5 pages saved as page0-4.json) plus Natural Earth 50m map units
  into `data.json` (~1 MB, not committed): signs, road lines traced as a minimum spanning tree of
  sign positions per road, junction positions averaged from sign descriptions, and "refs" (messages
  that name another stretch, e.g. "M25 J16-J12", parsed by regex).
- `index.html`: canvas map, direction A "road atlas" (paper #F3F0E6, motorway blue #1F4E9C,
  A-road green #2E7D4F, LED amber #FFB21E on #111, alert red #C8102E; Overpass + Doto).
- Known rough edges: road lines are approximate; junction boxes only where descriptions name
  junctions; A12 refs have no path (its signs are described by road names, not junction numbers);
  `[hca1]`-style symbol codes are stripped, not drawn.
