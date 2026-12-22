import type { LatestFile, SignFacts } from '../live/files.ts';
import type { Stretch } from '../network/types.ts';
import { readMessage, worst } from './kinds.ts';
import type { RoadIndex } from './roads.ts';
import { SLOW_MPH, speedsByStretch, timedParts, type TimedPart } from './speeds.ts';
import type { HoldUp, Reading, StretchTraffic, TrafficFile, Trouble } from './types.ts';

type Lit = LatestFile['lit'][number];

const sorted = (ids: Iterable<string>): string[] => [...new Set(ids)].sort();
const byId = <T extends { id: string }>(a: T, b: T): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A stretch's picture while it is being worked out. */
interface Draft { trouble: Trouble | null; fromKm: number; here: Set<string>; named: Set<string>; other: Set<string>; setAt: string[]; closedBy: Set<string> }

/**
 * Trouble older than this was left on: some signs stay for weeks (M60/9517B, "QUEUE AHEAD", from 30 September to December 2026;
 * A14/0914B, "A14 J8-J3 closed", from 21 September). Real queues are set again every few minutes. A closure that rightly lasts for
 * longer is in National Highways' closures, which are drawn by themselves.
 */
export const STUCK_AFTER_MS = 12 * 3_600_000;

/**
 * Journey times that have stood longer than this are forgotten too: no speed and no slow traffic from them. At night they
 * can stay the same for some hours; of 517 speeds on 2026-12-20 at 02:43 UTC none was 6 to 19 hours old, and 10 were 19
 * hours to 76 days old.
 */
export const TIMES_STAND_MS = 6 * 3_600_000;

/** Ages are measured from the newest message, not the clock, so a recording played back later still has its queues. */
function newestSet(lit: Lit[], readAt: Date): number {
  return lit.map(s => Date.parse(s.setAt)).filter(at => at <= readAt.getTime()).reduce((a, b) => Math.max(a, b), -Infinity);
}

/** What the lit signs say about the roads, worked out fresh from all of them. */
export function readTraffic(latest: LatestFile, facts: SignFacts[], roads: RoadIndex, readAt: Date): TrafficFile {
  const factsById = new Map(facts.map(f => [f.id, f]));
  const readings = new Map<string, Reading>();
  const drafts = new Map<string, Draft>();
  const draft = (id: string): Draft => {
    let d = drafts.get(id);
    if (!d) drafts.set(id, (d = { trouble: null, fromKm: Infinity, here: new Set(), named: new Set(), other: new Set(), setAt: [], closedBy: new Set() }));
    return d;
  };
  /** Named runs with trouble, per road and direction. */
  const runs: { stretches: Stretch[]; sign: string }[] = [];
  const parts: TimedPart[] = [];
  let unread = 0;
  let unplaced = 0;
  const newest = newestSet(latest.lit, readAt);
  const oldClosed = new Set<string>();
  /** Where the sign stands, or the stretch after it when it says so. */
  const standing = (at: { stretch: Stretch } | null, r: Reading): Stretch | null =>
    at && (r.afterJunction ? roads.after(at.stretch.id) : at.stretch);
  const placeOf = (sign: Lit) => {
    const f = factsById.get(sign.id);
    return f ? roads.place(f) : null;
  };
  const saidClosed = (sign: Lit, r: Reading): Stretch[] => {
    if (r.named.length > 0) return r.named.flatMap(n => roads.run(n.road, n.from, n.to) ?? []);
    const own = r.elsewhere ? null : standing(placeOf(sign), r);
    return own ? [own] : [];
  };

  for (const sign of latest.lit) {
    const key = JSON.stringify(sign.lines);
    let r = readings.get(key);
    if (!r) readings.set(key, (r = readMessage(sign.lines)));
    if (r.kind === 'unread') unread++;
    if (r.trouble && newest - Date.parse(sign.setAt) > STUCK_AFTER_MS) {
      if (r.trouble === 'closed') for (const s of saidClosed(sign, r)) oldClosed.add(s.id);
      continue;
    }
    if (r.named.length > 0) {
      unplaced += paintNamed(sign, r, roads, draft, runs);
      continue;
    }
    if (r.elsewhere) {
      if (r.trouble) unplaced++;
      continue;
    }
    const at = placeOf(sign);
    if (at && r.times.length > 0 && newest - Date.parse(sign.setAt) <= TIMES_STAND_MS) parts.push(...timedParts(sign, at, r.times, roads));
    if (r.trouble) {
      const target = standing(at, r);
      if (!target) {
        unplaced++;
        continue;
      }
      const d = draft(target.id);
      d.trouble = worst(d.trouble, r.trouble);
      d.fromKm = Math.min(d.fromKm, r.afterJunction ? 0 : at!.km);
      d.here.add(sign.id);
      d.setAt.push(sign.setAt);
    } else if (at && (r.onSlipRoad || r.kind === 'roadworks' || r.kind === 'weather')) {
      draft(at.stretch.id).other.add(sign.id);
    }
  }

  const speeds = speedsByStretch(parts);
  for (const [id, speed] of speeds) {
    const d = draft(id);
    // The whole stretch is slow on average, so the trouble starts at its beginning.
    if (speed.mph < SLOW_MPH && worst(d.trouble, 'slow') === 'slow') {
      d.trouble = 'slow';
      d.fromKm = 0;
    }
  }

  const stretches: StretchTraffic[] = [...drafts].map(([id, d]) => {
    const speed = speeds.get(id);
    return {
      id,
      trouble: d.trouble,
      fromKm: d.trouble ? round(d.named.size > 0 ? 0 : d.fromKm) : 0,
      here: sorted(d.here),
      named: sorted(d.named),
      ...(d.closedBy.size > 0 ? { closedBy: sorted(d.closedBy) } : {}),
      since: d.setAt.length ? d.setAt.reduce((a, b) => (a < b ? a : b)) : null,
      ...(speed ? { speed } : {}),
      other: sorted(d.other),
    };
  }).sort(byId);

  return { basedOn: latest.changedAt, readAt: readAt.toISOString(), stretches, ...(oldClosed.size > 0 ? { oldClosed: sorted(oldClosed) } : {}), holdUps: holdUps(runs, drafts, roads), unread, unplaced };
}

const round = (km: number): number => Math.round(km * 1000) / 1000;

/** Paint a named run; returns 1 when it is trouble that cannot be placed. */
function paintNamed(
  sign: Lit, r: Reading, roads: RoadIndex, draft: (id: string) => Draft, runs: { stretches: Stretch[]; sign: string }[],
): number {
  let missing = 0;
  for (const n of r.named) {
    const run = roads.run(n.road, n.from, n.to);
    if (!run) {
      missing = r.trouble ? 1 : 0;
      continue;
    }
    for (const s of run) {
      const d = draft(s.id);
      if (r.trouble) {
        d.trouble = worst(d.trouble, r.trouble);
        d.named.add(sign.id);
        if (r.trouble === 'closed') d.closedBy.add(sign.id);
        d.setAt.push(sign.setAt);
      } else {
        d.other.add(sign.id);
      }
    }
    if (r.trouble) runs.push({ stretches: run, sign: sign.id });
  }
  return missing;
}

/** Named runs that share a stretch or follow on from one another are one hold-up. */
function holdUps(runs: { stretches: Stretch[]; sign: string }[], drafts: Map<string, Draft>, roads: RoadIndex): HoldUp[] {
  const groups: { ids: Set<string>; naming: Set<string> }[] = [];
  for (const run of runs) {
    const ids = new Set(run.stretches.map(s => s.id));
    const touching = (g: { ids: Set<string> }): boolean =>
      [...ids].some(id => g.ids.has(id) || g.ids.has(roads.after(id)?.id ?? '')) ||
      [...g.ids].some(id => ids.has(roads.after(id)?.id ?? ''));
    const merged = { ids, naming: new Set([run.sign]) };
    for (const g of groups.filter(touching)) {
      g.ids.forEach(id => merged.ids.add(id));
      g.naming.forEach(id => merged.naming.add(id));
      groups.splice(groups.indexOf(g), 1);
    }
    groups.push(merged);
  }
  return groups.map(g => {
    const stretches = inTravelOrder(g.ids, roads);
    let trouble: Trouble | null = null;
    const local = new Set<string>();
    for (const id of stretches) {
      const d = drafts.get(id)!;
      trouble = worst(trouble, d.trouble);
      d.here.forEach(s => local.add(s));
    }
    return { id: stretches[0]!, stretches, trouble: trouble!, naming: sorted(g.naming), local: sorted(local) };
  }).sort((a, b) => b.naming.length - a.naming.length || byId(a, b));
}

function inTravelOrder(ids: Set<string>, roads: RoadIndex): string[] {
  const follows = new Set([...ids].map(id => roads.after(id)?.id).filter(id => id !== undefined && ids.has(id)));
  const order: string[] = [];
  for (const start of [...ids].filter(id => !follows.has(id)).sort()) {
    for (let id: string | undefined = start; id && ids.has(id) && !order.includes(id); id = roads.after(id)?.id) order.push(id);
  }
  // A whole ring (all of the M25 one way) has no start.
  return order.length === ids.size ? order : [...order, ...[...ids].filter(id => !order.includes(id)).sort()];
}
