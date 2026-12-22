/** Bad weather, in the order the worst wins: snow, then ice, fog, gusts, rain. */
export type Weather = 'snow' | 'ice' | 'fog' | 'gusts' | 'rain';

/** One forecast hour at one weather point. Null is no reading, never zero. */
export interface Hour {
  /** ISO UTC, the start of the hour. */
  at: string;
  gustMph: number | null;
  visibilityM: number | null;
  snowCm: number | null;
  rainMm: number | null;
  tempC: number | null;
}

/** One of the weather points along the network (`src/sources/weather-points.json`), as Open-Meteo placed it. */
export interface WeatherPoint { lat: number; lon: number; hours: Hour[] }

export type IssueKind = 'closed' | 'roadworks' | 'weather' | 'flood';
export type IssueSource = 'closures' | 'weather' | 'floods';

/** One thing a source says about one stretch. */
export interface Issue {
  source: IssueSource;
  id: string;
  kind: IssueKind;
  /** "Closed", "Lane closures", "Strong gusts", "Flood warning" */
  what: string;
  /** The closure's description, the forecast ("Gusts up to 55 mph, forecast"), the flood area's name. */
  detail: string;
  start: string | null;
  end: string | null;
  /** False for a planned closure inside its window: "Due now, not yet confirmed". */
  confirmed: boolean;
  weather?: Weather;
}

/** The lowest temporary speed limit of one sort on a stretch. No limit means that none is known, never that there is none. */
export interface SpeedLimit {
  mph: number;
  advisory: boolean;
  /** For roadworks; else set on the signs. */
  roadworks: boolean;
  /** When the first of the signals was set. Null for roadworks. */
  since: string | null;
  /** The parts of the stretch that it covers, in km from its start, in order. Never more than the records say. */
  parts: { fromKm: number; toKm: number }[];
  /** True when the parts are under 90% of the stretch. */
  onPart: boolean;
}

export interface StretchIssues {
  id: string;
  now: Issue[];
  /** Starting within the next 12 hours, soonest first. */
  comingUp: Issue[];
  /** A mainline closure in force: the band is hatched red, as "CLOSED" on a sign. */
  worst: 'closed' | null;
  /** The one symbol drawn beside the stretch: weather wins over a flood. */
  symbol: Weather | 'flood' | null;
  /**
   * At most one of each sort: mandatory and advisory, on signs and for roadworks. The page says which counts, as it
   * leaves out those of a source that is late by then.
   */
  limits?: SpeedLimit[];
}

export interface SourceState { readAt: string | null; late: boolean; replayOf?: string }

/** `live/issues.json`. */
export interface IssuesFile {
  generatedAt: string;
  sources: Record<IssueSource, SourceState>;
  /** Only stretches with something, sorted by id. */
  stretches: StretchIssues[];
  /** Shown floods. The outline is drawn for warnings only, simplified, as [lon, lat]; null for alerts and for an area not had. */
  floods: {
    id: string; title: string; place: string; warning: boolean; outline: [lon: number, lat: number][][] | null;
    /** False when its area could not be had (yet): on no stretch, counted as "not drawn" in the list. */
    placed: boolean;
  }[];
  /** Stretches with each. */
  counts: { closed: number; floods: number; weather: Partial<Record<Weather, number>> };
  /** Closures in force or coming up that could not be placed on a stretch. */
  unplaced: number;
  /** What planned closures may have shut, now or nearly. Missing in older files: then nobody knows. */
  plannedShut?: PlannedShut;
  /** When each source of speed limits was last read. The page hides limits that are too old by its own clock. */
  limitsReadAt?: { signs: string | null; roadworks: string | null };
}

/** For the emergency diversions (src/diversions/decide.ts): wide on purpose, as a planned closure has a diversion of its own. */
export interface PlannedShut {
  /** Stretches with a closure of the road, or of a slip road (on the stretch that ends at its junction), or near one that has no stretch. */
  stretches: string[];
  /** Roads with one that nobody knows the place of; `?` for one that names no road at all. */
  roads: string[];
}

/**
 * What puts a closure in force. 'active': National Highways' own status. 'planned-in-window': also a planned one
 * whose window has started, for when National Highways does not switch overnight closures to active.
 */
export type InForceRule = 'active' | 'planned-in-window';
