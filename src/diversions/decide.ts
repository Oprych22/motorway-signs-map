import type { Issue, IssuesFile } from '../issues/types.ts'; // types only: the page uses this module
import type { TrafficFile } from '../traffic/types.ts';
import type { Route } from './types.ts';

/** One sign can be wrong, or forgotten. */
const SIGNS_NEEDED = 2;

export interface Roads {
  /** What the signs say; null when it is missing or behind them. */
  traffic: TrafficFile | null;
  /** The closures; null when missing or old. */
  issues: IssuesFile | null;
}

const parts = (id: string): { road: string; carriageway: string; from: string; to: string } | null => {
  const [, carriageway, from, to] = /^([^/]+\/[^/]+)\/([^-/]+)-([^-/]+)$/.exec(id) ?? [];
  return carriageway && from && to ? { road: carriageway.split('/')[0]!, carriageway, from, to } : null;
};

/** `M6/southbound/J33-J32`, also for several stretches in a row: from the start of the first to the end of the last. */
export function runKey(run: string[]): string {
  const [first, last] = [parts(run[0] ?? ''), parts(run.at(-1) ?? '')];
  if (!first || !last) throw new Error(`Not a run of stretches: ${run.join(', ')}`);
  return `${first.carriageway}/${first.from}-${last.to}`;
}

const unplanned = (i: Issue): boolean => i.source === 'closures' && i.id.startsWith('signs/') && i.kind === 'closed';

/**
 * `sure`: shut unexpectedly, as two signs name it or an unplanned closure says. `shut`: closed on the map for any reason,
 * also by one sign, or by one that stands there and names no place; or called closed by a sign for so long that the map no
 * longer draws it.
 */
function closedStretches({ traffic, issues }: Roads): { sure: Set<string>; shut: Set<string> } {
  const [sure, shut] = [new Set<string>(), new Set<string>(traffic?.oldClosed)];
  for (const s of traffic?.stretches ?? []) {
    if (s.trouble === 'closed') shut.add(s.id);
    if ((s.closedBy?.length ?? 0) >= SIGNS_NEEDED) sure.add(s.id);
  }
  for (const s of issues?.stretches ?? []) {
    if (s.now.some(i => i.kind === 'closed')) shut.add(s.id);
    if (s.now.some(unplanned)) sure.add(s.id);
  }
  return { sure, shut };
}

/** The closed stretches in a row with `id`, in travel order; null when they do not make one line from a start to an end. */
function runAround(id: string, shut: Set<string>): string[] | null {
  const own = parts(id);
  if (!own) return null;
  const near = [...shut].flatMap(other => {
    const p = parts(other);
    return p?.carriageway === own.carriageway ? [{ id: other, ...p }] : [];
  });
  const run = [near.find(s => s.id === id)!];
  for (const ahead of [true, false]) {
    for (;;) {
      const end = ahead ? run.at(-1)! : run[0]!;
      const next = near.filter(s => (ahead ? s.from === end.to : s.to === end.from));
      if (next.length === 0) break;
      if (next.length > 1 || run.includes(next[0]!)) return null; // a fork in the road, or all the way round
      if (ahead) run.push(next[0]!);
      else run.unshift(next[0]!);
    }
  }
  return run.map(s => s.id);
}

/**
 * Whether a planned closure may have shut a stretch of `run`, or the stretch before or after it: the slip roads where the
 * route leaves and comes back are there. Also when one on the same road could not be placed.
 */
function plannedNear(run: string[], planned: NonNullable<IssuesFile['plannedShut']>): boolean {
  const [first, last] = [parts(run[0]!)!, parts(run.at(-1)!)!];
  return planned.roads.includes('?') || planned.roads.includes(first.road) || planned.stretches.some(id => {
    const p = parts(id);
    return run.includes(id) || (p?.carriageway === first.carriageway && (p.to === first.from || p.from === last.to));
  });
}

/**
 * The run of closed stretches around `id` that an emergency route may be looked up for, or null. Only when all of it is
 * surely shut unexpectedly and no planned closure is near: that has diversions of its own. Without the closures, with old
 * ones, or when they do not say what is planned, there is no telling, so no route.
 */
export function closedRun(id: string, roads: Roads): string[] | null {
  const { issues } = roads;
  if (!issues?.plannedShut || issues.sources.closures.late || issues.sources.closures.readAt === null) return null;
  const { sure, shut } = closedStretches(roads);
  if (!sure.has(id)) return null;
  const run = runAround(id, new Set([...shut, ...sure]));
  return run?.every(s => sure.has(s)) && !plannedNear(run, issues.plannedShut) ? run : null;
}

/** Whether `route` may be shown for `run`, as `closedRun` gave it: made for exactly that run, and not along another closed road. */
export function mayShow(route: Route, run: string[], roads: Roads): boolean {
  const { shut, sure } = closedStretches(roads);
  const { stretches, roads: unplaced } = roads.issues?.plannedShut ?? { stretches: [], roads: ['?'] };
  return route.covers.length === run.length && route.covers.every((s, i) => s === run[i]) && !unplaced.includes('?') &&
    !route.uses.some(s => shut.has(s) || sure.has(s) || stretches.includes(s) || unplaced.includes(s.split('/')[0]!));
}
