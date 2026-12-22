// The web page reads hour files with this too, so nothing from Node in here.
import type { Changed, Picture, ReplayHour, Step } from './types.ts';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function changed<T extends { id: string }>(before: T[], after: T[]): Changed<T> {
  const old = new Map(before.map(x => [x.id, JSON.stringify(x)]));
  const now = new Set(after.map(x => x.id));
  return { set: after.filter(x => old.get(x.id) !== JSON.stringify(x)), gone: before.filter(x => !now.has(x.id)).map(x => x.id) };
}

function apply<T extends { id: string }>(before: T[], { set, gone }: Changed<T>): T[] {
  const all = new Map(before.map(x => [x.id, x]));
  for (const id of gone) all.delete(id);
  for (const x of set) all.set(x.id, x);
  return [...all.values()].sort(byId);
}

function stepBetween(a: Picture, b: Picture): Step {
  const { stretches, ...traffic } = b.traffic;
  return {
    at: b.at,
    ...(a.signsFile === b.signsFile ? {} : { signsFile: b.signsFile }),
    ...(same(a.lit, b.lit) ? {} : { lit: changed(a.lit, b.lit) }),
    ...(same(a.traffic, b.traffic) ? {} : { traffic: { ...traffic, stretches: changed(a.traffic.stretches, stretches) } }),
    ...(same(a.issues, b.issues) ? {} : { issues: b.issues }),
  };
}

/** The first picture whole, then only what changes. The pictures are in order of time. */
export function packHour(h: {
  hour: string; rules: string; recorded: boolean; pictures: Picture[]; known: ReplayHour['known'];
}): ReplayHour {
  const { pictures, ...rest } = h;
  return { ...rest, start: pictures[0] ?? null, steps: pictures.slice(1).map((p, i) => stepBetween(pictures[i]!, p)) };
}

/** The newest picture at or before `at`; null before the first. */
export function pictureAt(hour: ReplayHour, at: string): Picture | null {
  const until = Date.parse(at);
  if (!hour.start || Date.parse(hour.start.at) > until) return null;
  let { signsFile, lit, traffic, issues, at: shown } = hour.start;
  for (const step of hour.steps) {
    if (Date.parse(step.at) > until) break;
    shown = step.at;
    if (step.signsFile !== undefined) signsFile = step.signsFile;
    if (step.lit) lit = apply(lit, step.lit);
    if (step.traffic) traffic = { ...step.traffic, stretches: apply(traffic.stretches, step.traffic.stretches) };
    if (step.issues !== undefined) issues = step.issues;
  }
  // Own lists, so that whoever gets them cannot change the hour.
  return { at: shown, signsFile, lit: [...lit], traffic: { ...traffic, stretches: [...traffic.stretches] }, issues };
}
