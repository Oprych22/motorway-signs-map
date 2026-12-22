export type Kind =
  | 'queue' | 'slow' | 'incident' | 'closed' | 'delay' | 'journeyTime' | 'roadworks' | 'weather' | 'information' | 'unread';

/** What a stretch is painted with. */
export type Trouble = 'closed' | 'queue' | 'slow';

/** As written on the sign: `M25 J7-J5` gives { road: 'M25', from: 'J7', to: 'J5' }. `A1M` is read as `A1(M)`. */
export interface NamedRun { road: string; from: string; to: string }

/** `J41 25 MINS` gives { to: 'J41', minutes: 25 }; `TO J65 GATESHEAD / 20 MILES / 21 MINS` adds miles: 20. */
export interface JourneyTime { to: string; minutes: number; miles?: number }

export interface Reading {
  kind: Kind;
  trouble: Trouble | null;
  /** Only runs between two junctions. */
  named: NamedRun[];
  /** About another place that is not a run of junctions ("A1 CLOSED / AFTER A47"): never painted where the sign stands. */
  elsewhere: boolean;
  /** "AFTER JCT" */
  afterJunction: boolean;
  /** "ON SLIP ROAD", a slip, exit or junction closed: nothing on the main road. */
  onSlipRoad: boolean;
  times: JourneyTime[];
}

/** What the signs say about one stretch. */
export interface StretchTraffic {
  id: string;
  trouble: Trouble | null;
  /** km from the stretch's start where the trouble begins; 0 when a named run covers it. */
  fromKm: number;
  /** Ids of signs standing on it that report trouble. */
  here: string[];
  /** Ids of signs elsewhere naming it with trouble. */
  named: string[];
  /** Those of `named` that say it is closed. */
  closedBy?: string[];
  /** Earliest set time of `here` and `named`. */
  since: string | null;
  speed?: { mph: number; at: string };
  /** Ids of signs on it, or naming it, with roadworks, weather or slip-road messages (card only). */
  other: string[];
}

/** A stretch, or run of stretches, that other signs name with trouble. `id` is its first stretch. */
export interface HoldUp { id: string; stretches: string[]; trouble: Trouble; naming: string[]; local: string[] }

/** `live/traffic.json` */
export interface TrafficFile {
  /** `latest.changedAt` it was read from. */
  basedOn: string;
  readAt: string;
  /** Only those with trouble, a speed or `other`. Sorted by id. */
  stretches: StretchTraffic[];
  /**
   * Ids of stretches that a sign has called closed for over 12 hours, sorted. Not drawn, as the sign may be forgotten, but no
   * diversion may use them, as it may be right. Left out when there are none.
   */
  oldClosed?: string[];
  /** Most `naming` first. */
  holdUps: HoldUp[];
  /** Lit signs whose message is unread. */
  unread: number;
  /** Lit signs with trouble whose place or named run is not in the network. */
  unplaced: number;
}
