export type SourceName =
  | 'closures-unplanned' | 'closures-planned' | 'speed-limits-unplanned' | 'speed-limits-planned'
  | 'weather' | 'warnings' | 'floods' | 'tfl' | 'holidays';

/** What every source other than the signs boils down to. */
export interface RoadEvent {
  source: SourceName;
  id: string;
  kind: 'closure' | 'weatherWarning' | 'flood' | 'disruption' | 'holiday' | 'speedLimit';
  title: string;
  place: string;
  status: string | null;
  /** ISO UTC; a date only for holidays. */
  start: string | null;
  end: string | null;
  /**
   * Empty when the source gives no position. Never draw it as one path: for closures it can hold the points
   * of several separate road sections, in no useful order.
   */
  line: [lat: number, lon: number][];
  /** Closures: National Highways' roadOrCarriagewayOrLaneManagementType value, e.g. 'carriagewayClosures'. */
  management?: string | null;
  /** When the source was first seen without it: no longer true, only remembered. See `keepGoneMs`. */
  goneAt?: string;
  /** Floods: the EA severity level, 1 severe to 4 no longer in force. */
  level?: number | null;
  /** Speed limits: in miles an hour, null when the feed gives a speed that no sign shows. */
  mph?: number | null;
  /** Speed limits: true when advisory, not mandatory. */
  advisory?: boolean;
  /** Speed limits: where, as separate lines on the main road; those of slip and link roads are left out. */
  lines?: [lat: number, lon: number][][];
  /** Speed limits: the length of all lines, slip and link roads too. */
  km?: number;
}

export interface SourceDefinition {
  name: SourceName;
  /**
   * Throws when the answer is not usable. Runs for every source that has one, with or without a parser,
   * always after the raw answer is kept. For what a parser would not notice, or where there is none.
   */
  check?: (pages: unknown[]) => void;
  /** Fewer events than this means the feed is broken, not that the road is clear. */
  minEvents: number;
  /** An event that the source stops sending while it is active or in its window, or when it has just ended, is kept this long, with `goneAt`. Without it, it goes at once. */
  keepGoneMs?: number;
  /** Null: the raw answer is kept, nothing more. */
  parse: ((pages: unknown[]) => RoadEvent[]) | null;
}

/** When a source last answered usably. */
export interface Freshness {
  source: SourceName;
  okAt: string;
  eventCount: number;
}

export interface EventStore {
  readEvents(source: SourceName): Promise<Map<string, RoadEvent>>;
  apply(source: SourceName, c: { put: RoadEvent[]; removed: string[]; seenAt: string }): Promise<void>;
  writeFreshness(f: Freshness): Promise<void>;
  readFreshness(source: SourceName): Promise<Freshness | null>;
}
