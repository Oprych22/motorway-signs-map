import type { JourneyTime, Kind, NamedRun, Reading, Trouble } from './types.ts';

const RANK: Record<Trouble, number> = { slow: 1, queue: 2, closed: 3 };

/** Worst wins: closed, then queue, then slow. */
export function worst(a: Trouble | null, b: Trouble | null): Trouble | null {
  if (!a) return b;
  if (!b) return a;
  return RANK[a] >= RANK[b] ? a : b;
}

/** `A1M` and `A1(M)` both give `A1(M)`. */
const road = (text: string): string => text.split('/').map(r => r.replace(/^(A\d+)\(?M\)?$/, '$1(M)')).join('/');
const ROAD = String.raw`(?:M\d+|A\d+(?:\(M\)|M)?)`;
const JUNCTION = String.raw`J?\d+[A-Z]?`;
const junction = (text: string): string => (text.startsWith('J') ? text : `J${text}`);

const RUN = new RegExp(String.raw`^(${ROAD}) J(\d+[A-Z]?) ?(?:-|TO) ?J(\d+[A-Z]?)\b`);
const ROAD_CLOSED = new RegExp(String.raw`^(${ROAD}) (?:ROAD )?CLOSED\b`);
const MONTH = /\b\d{1,2}(?:-\d{1,2})? (?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\b/;
const PLANNED = [MONTH, /\b\d{1,2}(?:-\d{1,2})? ?(?:AM|PM)\b/, /\bPM DELAYS\b/, /\bEVENING\b/, /\bEXPECT\b/, /\b\d+ ?HRS? CLOSURE\b/, /\bTOMORROW\b/];
const SLIP = /\bON SLIP ROAD\b|\b(?:EXIT|ENTRY|SLIP|SLIP ROAD|ACCESS) CLOSED\b|\bNO ACCESS\b/;
const SINGLE_JUNCTION = new RegExp(String.raw`^(?:${ROAD} )?J\d+[A-Z]?$`);
const SERVICES = /\b(?:SVCS|SERVICES)\b/;
const CLOSED = /\bCLOSED\b|\bCLOSURE\b/;
/** Part of the carriageway closed: roadworks, or what else the sign says, never the road closed. */
const LANES_CLOSED = /\b(?:(?:LEFT|RIGHT|MIDDLE|CENTRE|INSIDE|OUTSIDE|\d+) )?LANES?(?: \d+(?: ?(?:&|AND|-|,) ?\d+)*)? CLOSED\b|\bHARD SHOULDER CLOSED\b/;
const EVERY_LANES_CLOSED = new RegExp(LANES_CLOSED.source, 'g');
const QUEUE = /\bQUEUES?\b/;
const DELAY = /\bDELAYS?\b/;
const SLOW = /\bCONGESTION\b|\bSLOW DOWN\b/;
const INCIDENT = /\bOBSTRUCTION\b|\bCOLLISION\b|\bACCIDENT\b|\bDEBRIS\b|\bPEDESTRIANS?\b|\bSTRANDED\b|\bINCIDENT\b|\bBROKEN DOWN\b|\bANIMALS?\b/;
const ROADWORKS = /\bREPAIRS\b|\bROAD ?WORKS\b|\bWORKFORCE\b|\bLANE CLOSURE\b|\bUNDER TEST\b|\bSYSTEM TEST\b|\bSIGNAL DISRUPTION\b|\bUNEVEN ROAD\b|\bSURVEY\b/;
const WEATHER = /\bFOG\b|\bICE\b|\bICY\b|\bSNOW\b|\bSURFACE WATER\b|\bFLOOD(?:ING)?\b|\bHIGH WINDS?\b|\bSPRAY\b|\bSALT\b|\bGRITTING\b/;
const INFORMATION = /\bSAFE TYRES\b|\bDART CHARGE\b|\bHOG\b|\bTOLL CLEAR\b|\bWEIGHT LIMIT\b|\bHGVS\b|\bSPEED LIMIT\b|\bCAUTION\b|\bTHINK\b|\bTIREDNESS\b|\bBREAK\b/;
const MINUTES = /\b(\d+) MINS?\b/;
const ANY_ROAD = /\b[MAB]\d+/;
const OTHER_TROUBLE = [QUEUE, DELAY, SLOW, INCIDENT, ROADWORKS, WEATHER, MINUTES];

/** `J41 25 MINS`, `15A 10 MINS` or `A1M 13 MINS`, one target a line. */
const TIME_LINE = new RegExp(String.raw`^(${ROAD}|${JUNCTION}) (\d+) MINS?$`);

function readTimes(lines: string[]): JourneyTime[] {
  if (lines.every(l => TIME_LINE.test(l))) {
    return lines.map(l => {
      const [, to, minutes] = TIME_LINE.exec(l)!;
      return { to: /^\d/.test(to!) || to!.startsWith('J') ? junction(to!) : road(to!), minutes: Number(minutes) };
    });
  }
  const text = lines.join(' ');
  // A time by another route says nothing about this road.
  if (/\bVIA\b/.test(text)) return [];
  const target = new RegExp(String.raw`^(?:TO )?(?:(${ROAD}(?:\/${ROAD})*)(?: (J\d+[A-Z]?))?(?: |$)|(J\d+[A-Z]?)(?: |$)|([A-Z' ]+)$)`).exec(lines[0]!);
  const minutes = MINUTES.exec(text);
  if (!target || !minutes) return [];
  const [, r, rJunction, j, place] = target;
  const to = r ? (rJunction ? `${road(r)} ${rJunction}` : road(r)) : j ?? place!.trim();
  const miles = /\b(\d+) MILES?\b/.exec(text);
  return [{ to, minutes: Number(minutes[1]), ...(miles ? { miles: Number(miles[1]) } : {}) }];
}

function kindOf(text: string, lines: string[]): { kind: Kind; trouble: Trouble | null } {
  if (LANES_CLOSED.test(text)) {
    const rest = kindOf(text.replace(EVERY_LANES_CLOSED, ' ').replace(/\s+/g, ' ').trim(), lines);
    return rest.kind === 'unread' || rest.kind === 'information' ? { kind: 'roadworks', trouble: null } : rest;
  }
  const slowDown = /\bSLOW DOWN\b/.test(text);
  const at = (kind: Kind, trouble: Trouble | null): { kind: Kind; trouble: Trouble | null } =>
    ({ kind, trouble: slowDown ? (trouble ?? 'slow') : trouble });
  if (SERVICES.test(text)) return at('information', null);
  if (ROADWORKS.test(text)) return at('roadworks', null);
  if (CLOSED.test(text)) return at('closed', 'closed');
  if (/\bNO ACCESS\b/.test(text)) return at('closed', 'closed');
  if (QUEUE.test(text)) return at('queue', 'queue');
  if (INCIDENT.test(text)) return at('incident', 'slow');
  if (DELAY.test(text)) return at('delay', 'slow');
  if (WEATHER.test(text)) return at('weather', null);
  if (SLOW.test(text)) return at('slow', 'slow');
  if (MINUTES.test(text) && readTimes(lines).length + (/\bVIA\b/.test(text) ? 1 : 0) > 0) return at('journeyTime', null);
  if (INFORMATION.test(text)) return at('information', null);
  return at('unread', null);
}

/**
 * The run of a later line, when the closure can only be about that: no other line names a road, and the run has no other
 * trouble of its own. "A417 CLOSED / M5 J12-J11 DELAYS" does not close the M5.
 */
function runBelow(lines: string[]): RegExpExecArray | null {
  const at = lines.findIndex(l => RUN.test(l));
  if (at < 0 || lines.some((l, i) => i !== at && ANY_ROAD.test(l))) return null;
  return OTHER_TROUBLE.some(word => word.test(lines[at]!)) ? null : RUN.exec(lines[at]!);
}

/** Whether the closure is of another road, and the first line's run has its own trouble: "M5 J12-J11 DELAYS / A417 CLOSED". */
function closesOther(first: RegExpExecArray, lines: string[]): boolean {
  const other = lines.findIndex((l, i) => {
    const named = i > 0 ? ROAD_CLOSED.exec(l) : null;
    return named !== null && road(named[1]!) !== road(first[1]!);
  });
  if (other < 0) return false;
  const own = lines.slice(0, other).join(' ');
  return !CLOSED.test(own) && OTHER_TROUBLE.some(word => word.test(own));
}

/** What a sign's message means. Symbol codes such as `[hca1]` are taken out first. */
export function readMessage(said: string[]): Reading {
  const lines = said.map(l => l.toUpperCase().replace(/\[\w+\]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const text = lines.join(' ');
  const none: Reading = { kind: 'unread', trouble: null, named: [], elsewhere: false, afterJunction: false, onSlipRoad: false, times: [] };
  if (!text) return none;
  if (PLANNED.some(p => p.test(text))) return { ...none, kind: 'information' };

  let { kind, trouble } = kindOf(text, lines);
  // "CLOSED / M6 J9-J10" is about that run, not about where the sign stands. Only for closed roads: what a queue names further on is not where it is.
  const first = RUN.exec(lines[0]!);
  const run = first ? (kind === 'closed' && closesOther(first, lines) ? null : first) : kind === 'closed' ? runBelow(lines) : null;
  const named: NamedRun[] = run ? [{ road: road(run[1]!), from: `J${run[2]!}`, to: `J${run[3]!}` }] : [];
  const onSlipRoad = SLIP.test(text) || (kind === 'closed' && !run && SINGLE_JUNCTION.test(lines[0]!));
  if (onSlipRoad) trouble = null;
  const elsewhere = !run && kind !== 'journeyTime' && (new RegExp(`^${ROAD}\\b`).test(lines[0]!) || /\bTUNNEL\b|\bTNL\b|\bBRIDGE\b/.test(text));
  const times = kind === 'journeyTime' ? readTimes(lines) : [];
  if (kind === 'journeyTime' && times.length === 0 && !/\bVIA\b/.test(text)) kind = 'unread';
  return { kind, trouble, named, elsewhere, afterJunction: /\bAFTER (?:JCT|JUNCTION)\b/.test(text), onSlipRoad, times };
}
