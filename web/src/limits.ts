import type { IssuesFile, SpeedLimit, StretchIssues } from '../../src/issues/types.ts'; // types only

/** Without a good reading for longer than this a limit is not shown, as in src/events/registry.ts. */
const TOO_OLD_MS = { signs: 15 * 60_000, roadworks: 150 * 60_000 };

/**
 * The file without the speed limits that nobody has confirmed lately, by the server's time `now`: also when the file
 * itself is no longer written. An old limit is worse than none.
 */
export function withoutOldLimits(file: IssuesFile | null, now: Date): IssuesFile | null {
  if (!file?.stretches.some(s => s.limits)) return file;
  // Written so that a time that is missing or cannot be read counts as too old.
  const good = (what: 'signs' | 'roadworks'): boolean =>
    now.getTime() - Date.parse(file.limitsReadAt?.[what] ?? '') <= TOO_OLD_MS[what];
  const [signs, roadworks] = [good('signs'), good('roadworks')];
  if (signs && roadworks) return file;
  return { ...file, stretches: file.stretches.map(s => (s.limits ? { ...s, limits: s.limits.filter(l => (l.roadworks ? roadworks : signs)) } : s)) };
}

/** Negative when `a` is the one to show: the lowest, then what the signs say. */
const order = (a: SpeedLimit, b: SpeedLimit): number => a.mph - b.mph || Number(a.roadworks) - Number(b.roadworks);

/**
 * What to say of a stretch: the lowest mandatory limit, and an advisory one only when it is lower. They are two facts,
 * so an advisory limit never hides a mandatory one. Nothing where a closure is in force.
 */
export function limitsOf(stretch: StretchIssues | null): { mandatory?: SpeedLimit; advisory?: SpeedLimit } {
  if (!stretch?.limits || stretch.worst === 'closed') return {};
  const [mandatory] = stretch.limits.filter(l => !l.advisory).sort(order);
  const [advisory] = stretch.limits.filter(l => l.advisory).sort(order);
  return {
    ...(mandatory ? { mandatory } : {}),
    ...(advisory && (!mandatory || advisory.mph < mandatory.mph) ? { advisory } : {}),
  };
}
