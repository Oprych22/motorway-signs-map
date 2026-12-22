import type { LatestFile, SignFacts } from '../../src/live/files.ts'; // types only: the module itself needs Node
import type { IssuesFile } from '../../src/issues/types.ts';
import type { TrafficFile } from '../../src/traffic/types.ts';
import { ageOf, type Age } from './age.ts';

export interface LiveSign extends SignFacts {
  lit: boolean;
  type: string | null;
  lines: string[];
  setAt: string | null;
}

export interface LiveState {
  signs: Map<string, LiveSign>;
  checkedAt: string;
  /** When the signs last changed: what the traffic picture is compared with. */
  changedAt: string;
  recorded: boolean;
  /** What the signs mean, read on the server; null until there has been a good one. */
  traffic: TrafficFile | null;
  /** Closures, weather and floods, read on the server; null when there is no good one under 20 minutes old. */
  issues: IssuesFile | null;
}

const CHECK_EVERY = 30_000;
/** The issues reader runs every 15 minutes at least: an issues file older than this is not shown as now. */
export const ISSUES_TOO_OLD = 20 * 60_000;
const GIVE_UP_AFTER = 20_000;
const AGE_EVERY = 10_000;

export const isText = (value: unknown): value is string => typeof value === 'string';

function readLatest(content: unknown): LatestFile {
  const file = (content ?? {}) as Partial<LatestFile>;
  const good =
    isText(file.checkedAt) &&
    !Number.isNaN(Date.parse(file.checkedAt)) &&
    isText(file.changedAt) &&
    typeof file.recorded === 'boolean' &&
    isText(file.signsFile) &&
    /^signs-\w+\.json$/.test(file.signsFile) &&
    Array.isArray(file.lit) &&
    file.lit.every(sign => isText(sign?.id) && Array.isArray(sign.lines) && sign.lines.every(isText));
  if (!good) throw new Error('latest.json does not have the shape it should');
  return file as LatestFile;
}

function readTraffic(content: unknown): TrafficFile {
  const file = (content ?? {}) as Partial<TrafficFile>;
  const good =
    isText(file.basedOn) &&
    !Number.isNaN(Date.parse(file.basedOn)) &&
    Array.isArray(file.stretches) &&
    file.stretches.every(s => isText(s?.id) && Number.isFinite(s.fromKm)) &&
    Array.isArray(file.holdUps);
  if (!good) throw new Error('traffic.json does not have the shape it should');
  return file as TrafficFile;
}

function readIssues(content: unknown): IssuesFile {
  const file = (content ?? {}) as Partial<IssuesFile>;
  const good =
    isText(file.generatedAt) &&
    !Number.isNaN(Date.parse(file.generatedAt)) &&
    typeof file.sources === 'object' && file.sources !== null &&
    ['closures', 'weather', 'floods'].every(name => typeof file.sources?.[name as keyof IssuesFile['sources']]?.late === 'boolean') &&
    Array.isArray(file.stretches) &&
    file.stretches.every(s => isText(s?.id) && Array.isArray(s.now) && Array.isArray(s.comingUp)) &&
    Array.isArray(file.floods) &&
    typeof file.counts === 'object' && file.counts !== null;
  if (!good) throw new Error('issues.json does not have the shape it should');
  return file as IssuesFile;
}

/** The file while it is under 20 minutes old by the server's clock; null after. */
const current = (file: IssuesFile | null, now: number): IssuesFile | null =>
  file && now - Date.parse(file.generatedAt) <= ISSUES_TOO_OLD ? file : null;

export function readFacts(content: unknown): SignFacts[] {
  const good =
    Array.isArray(content) &&
    (content as Partial<SignFacts>[]).every(
      sign => isText(sign?.id) && isText(sign.place) && Number.isFinite(sign.lat) && Number.isFinite(sign.lon),
    );
  if (!good) throw new Error('The signs file does not have the shape it should');
  return content as SignFacts[];
}

/** Every sign with its message, if it has one. */
export function join(facts: SignFacts[], lit: LatestFile['lit']): Map<string, LiveSign> {
  const messages = new Map(lit.map(sign => [sign.id, sign]));
  return new Map(
    facts.map(fact => {
      const message = messages.get(fact.id);
      const { type = null, lines = [], setAt = null } = message ?? {};
      return [fact.id, { ...fact, lit: message !== undefined, type, lines, setAt }];
    }),
  );
}

/** Two signs look the same when all but the administration of their message agrees. */
const look = ({ type: _type, setAt: _setAt, ...rest }: LiveSign): string => JSON.stringify(rest);

/** Signs that were lit, went dark or say something else; also those that are new, have moved or have gone. */
export function changes(before: Map<string, LiveSign>, after: Map<string, LiveSign>): Set<string> {
  const changed = new Set([...before.keys()].filter(id => !after.has(id)));
  for (const [id, sign] of after) {
    const old = before.get(id);
    if (!old || look(old) !== look(sign)) changed.add(id);
  }
  return changed;
}

/** What the server's clock said, and what the device's two clocks said at that moment. */
interface Reading {
  server: number;
  wall: number;
  steady: number;
}

/** A cache between us and the server passes the old `Date` on, and says in `Age` how many seconds it kept the answer. */
function readClock({ headers }: Response): Reading {
  const date = Date.parse(headers.get('Date') ?? '');
  const kept = Number(headers.get('Age')) || 0;
  return { server: Number.isNaN(date) ? Date.now() : date + kept * 1000, wall: Date.now(), steady: performance.now() };
}

/**
 * The server's time now. The steady clock may stop while the device sleeps, and the other one can be set back;
 * the larger of the two never makes the signs look newer than they are.
 */
const serverTime = (clock: Reading): number => clock.server + Math.max(Date.now() - clock.wall, performance.now() - clock.steady);

/**
 * Reads the live files now, every 30 seconds while the page is visible, and at once when it is visible or online
 * again. `onState` hears every good check; a bad one changes nothing. The first `changed` holds every sign.
 * `onAge` hears the age whenever its words change. `now` is the server's time, once there has been a good check.
 */
export function startLive(o: { base: string; onState(s: LiveState, changed: Set<string>): void; onAge(a: Age): void }): { stop(): void; now(): Date } {
  let state: LiveState | undefined;
  let clock: Reading = { server: 0, wall: 0, steady: 0 };
  let facts: { file: string; signs: SignFacts[] } | undefined;
  let traffic: TrafficFile | null = null;
  let issues: IssuesFile | null = null;
  let request: AbortController | undefined;
  let failed = false;
  let told = '';
  let timers: ReturnType<typeof setInterval>[] = [];

  function tellAge(): void {
    let age = ageOf(state?.checkedAt ?? null, serverTime(clock), navigator.onLine);
    if (failed && age.state === 'none') age = { ...age, text: 'The signs could not be loaded. Trying again every 30 seconds' };
    if (age.text === told) return;
    told = age.text;
    o.onAge(age);
  }

  async function check(): Promise<void> {
    request?.abort();
    const mine = (request = new AbortController());
    const giveUp = setTimeout(() => mine.abort(), GIVE_UP_AFTER);
    const get = async (file: string, cache?: RequestCache): Promise<Response> => {
      const response = await fetch(o.base + file, { signal: mine.signal, ...(cache && { cache }) });
      if (!response.ok) throw new Error(`${file}: ${response.status}`);
      return response;
    };
    let next: LiveState;
    // At the same time as the signs. A bad or missing one keeps the last good one: it says how old it is itself.
    const trafficRead = get('traffic.json', 'no-store').then(async r => readTraffic(await r.json())).catch((error: unknown) => {
      if (mine === request) console.warn('The traffic could not be read.', error);
      return traffic;
    });
    const issuesRead = get('issues.json', 'no-store').then(async r => readIssues(await r.json())).catch((error: unknown) => {
      if (mine === request) console.warn('The issues could not be read.', error);
      return issues;
    });
    try {
      // Past the browser's own cache, which keeps the file for 30 seconds without saying how old it is.
      const response = await get('latest.json', 'no-store');
      const reading = readClock(response);
      const { checkedAt, changedAt, recorded, signsFile, lit } = readLatest(await response.json());
      const named = facts?.file === signsFile ? facts : { file: signsFile, signs: readFacts(await (await get(signsFile)).json()) };
      const read = await trafficRead;
      const readIssuesFile = await issuesRead;
      if (mine !== request) return;
      facts = named;
      clock = reading;
      failed = false;
      traffic = read;
      // Too old, newly read or kept: nothing from it is shown as now.
      issues = current(readIssuesFile, serverTime(clock));
      next = { signs: join(named.signs, lit), checkedAt, changedAt, recorded, traffic, issues };
    } catch (error) {
      if (mine !== request) return; // a newer check has taken over
      console.warn('The signs could not be read.', error);
      failed = true;
      tellAge();
      return;
    } finally {
      clearTimeout(giveUp);
    }
    const changed = changes(state?.signs ?? new Map<string, LiveSign>(), next.signs);
    state = next;
    o.onState(state, changed);
    tellAge();
  }

  function wake(): void {
    for (const timer of timers) clearInterval(timer);
    timers = [];
    if (document.hidden) return;
    tellAge(); // before the check: after hours asleep the old signs must not look new
    timers = [setInterval(tellAge, AGE_EVERY), setInterval(() => void check(), CHECK_EVERY)];
    void check();
  }

  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  window.addEventListener('offline', tellAge);
  wake();
  if (document.hidden) void check(); // opened in a background tab: ready when it is looked at

  return {
    now: () => new Date(serverTime(clock)),
    stop() {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', tellAge);
      for (const timer of timers) clearInterval(timer);
      request?.abort();
      request = undefined;
    },
  };
}
