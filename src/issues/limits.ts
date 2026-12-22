import { overdue, type Environment } from '../events/registry.ts';
import type { Freshness, RoadEvent, SourceName } from '../events/types.ts';
import { kmBetween, nearestOn, type Point } from '../network/geo.ts';
import type { Stretch } from '../network/types.ts';
import type { RoadIndex } from '../traffic/roads.ts';
import { placeLimit } from './place.ts';
import type { SpeedLimit } from './types.ts';

type Part = SpeedLimit['parts'][number];

/** How far a limit's line may be from the stretch's: the other carriageway is 11 m or more away, our own at most 13. */
const NEAR_KM = 0.015;
/** A line is looked at this often, so a part ends at most this much too early. */
const STEP_KM = 0.02;
/** Less than this on a stretch is where a limit of the next one begins, unless it is all there is of it. */
const SHORT_KM = 0.2;
/** Signals stand some hundred metres apart: parts of one limit this near each other are one. Roadworks say all of theirs. */
const JOIN_KM = { signs: 0.5, roadworks: 0.05 };
/** A stretch covered at least this much is covered. */
const WHOLE = 0.9;

const lengthOf = (line: Point[]): number => line.slice(1).reduce((km, p, i) => km + kmBetween(line[i]!, p), 0);

/** Where on a stretch `p` is, in km from its start; null when it is not on it. */
function kmOn(p: Point, line: Point[]): number | null {
  let best = { off: NEAR_KM, km: null as number | null };
  let walked = 0;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!];
    const near = nearestOn(p, a, b);
    if (near.km <= best.off) best = { off: near.km, km: walked + kmBetween(a, near.at) };
    walked += kmBetween(a, b);
  }
  return best.km;
}

/** Parts in order, those at most `gap` apart joined. */
function join(parts: Part[], gap: number): Part[] {
  const joined: Part[] = [];
  for (const part of parts.toSorted((a, b) => a.fromKm - b.fromKm)) {
    const last = joined.at(-1);
    if (last && part.fromKm - last.toKm <= gap) last.toKm = Math.max(last.toKm, part.toKm);
    else joined.push({ ...part });
  }
  return joined;
}

const covered = (parts: Part[]): number => parts.reduce((km, p) => km + p.toKm - p.fromKm, 0);

/** The parts of a stretch that these lines run along. */
export function partsOn(lines: Point[][], stretch: Pick<Stretch, 'line'>): Part[] {
  const parts: Part[] = [];
  for (const line of lines) {
    let part: Part | null = null;
    const look = (p: Point): void => {
      const km = kmOn(p, stretch.line);
      if (km === null) part = null;
      else if (part === null) parts.push((part = { fromKm: km, toKm: km }));
      else part = Object.assign(part, { fromKm: Math.min(part.fromKm, km), toKm: Math.max(part.toKm, km) });
    };
    line.forEach((b, i) => {
      const a = line[i - 1];
      const steps = a ? Math.max(1, Math.ceil(kmBetween(a, b) / STEP_KM)) : 1;
      for (let n = 1; n <= steps; n++) {
        look(a ? [a[0] + (n / steps) * (b[0] - a[0]), a[1] + (n / steps) * (b[1] - a[1])] : b);
      }
    });
  }
  return join(parts.filter(p => p.toKm > p.fromKm), STEP_KM);
}

const metres = (km: number): number => Number(km.toFixed(3));

/**
 * The temporary speed limits of each stretch that has any: the lowest of each sort, and the parts it covers. A source
 * that is late counts for nothing: an old limit is worse than none. `notPlaced` says how many are left out, by reason.
 */
export function readLimits(i: {
  limits: RoadEvent[]; fresh: Map<SourceName, Freshness>; roads: RoadIndex; now: Date; env: Environment;
}): { limits: Map<string, SpeedLimit[]>; notPlaced: Record<string, number> } {
  const late = new Set(overdue(i.now, ['speed-limits-planned', 'speed-limits-unplanned'], i.fresh, i.env));
  /** By stretch, then by sort. */
  const found = new Map<string, Map<string, SpeedLimit>>();
  const notPlaced: Record<string, number> = {};
  const leaveOut = (reason: string): void => { notPlaced[reason] = (notPlaced[reason] ?? 0) + 1; };

  for (const e of i.limits) {
    if (late.has(e.source) || (e.end !== null && Date.parse(e.end) <= i.now.getTime())) continue;
    if (e.mph === null || e.mph === undefined) {
      leaveOut('not a speed we know');
      continue;
    }
    const placed = placeLimit(e, i.roads);
    if (!('stretches' in placed)) {
      leaveOut(placed.unplaced);
      continue;
    }
    const roadworks = e.source === 'speed-limits-planned';
    const advisory = e.advisory === true;
    const on = placed.stretches.flatMap(id => {
      const parts = partsOn(e.lines ?? [], i.roads.byId.get(id)!);
      const km = covered(parts);
      // Short, but as long as the record itself: that is what it is about.
      return km >= SHORT_KM || (km > 0 && km >= (e.km ?? Infinity) - 2 * STEP_KM) ? [{ id, parts }] : [];
    });
    if (on.length === 0) leaveOut('hardly on the stretch');
    for (const { id, parts } of on) {
      const sorts = found.get(id) ?? new Map<string, SpeedLimit>();
      found.set(id, sorts);
      const sort = `${roadworks} ${advisory}`;
      const other = sorts.get(sort);
      if (other && other.mph < e.mph) continue;
      const since = roadworks ? null : e.start;
      if (!other || other.mph > e.mph) sorts.set(sort, { mph: e.mph, advisory, roadworks, since, parts, onPart: false });
      else {
        other.parts.push(...parts);
        // Several signals say the same: since the first of them.
        if (since !== null && (other.since === null || since < other.since)) other.since = since;
      }
    }
  }

  const limits = new Map<string, SpeedLimit[]>();
  for (const [id, sorts] of found) {
    const whole = lengthOf(i.roads.byId.get(id)!.line);
    limits.set(id, [...sorts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, limit]) => {
      const parts = join(limit.parts, limit.roadworks ? JOIN_KM.roadworks : JOIN_KM.signs);
      return {
        ...limit,
        parts: parts.map(p => ({ fromKm: metres(p.fromKm), toKm: metres(p.toKm) })),
        onPart: covered(parts) < WHOLE * whole,
      };
    }));
  }
  return { limits, notPlaced };
}
