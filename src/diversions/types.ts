/** The symbol on the road's yellow patches that marks a diversion. */
export interface RouteSymbol { shape: 'square' | 'triangle' | 'circle' | 'diamond'; solid: boolean }

/** The strictest limit on the way, in metres and tonnes. */
export interface RouteLimits { height?: number; width?: number; length?: number; weight?: number }

/** National Highways' emergency route for one closed run of stretches: one file of data/diversions/. */
export interface Route {
  /** The run it is for, in travel order. Not for any part of it, nor for a longer one. */
  covers: string[];
  /** Null when the data names none, or one that is not of the eight. */
  symbol: RouteSymbol | null;
  /** Classes 2a and 2b: not for heavy goods vehicles. The others say nothing about what else fits. */
  notForHgv: boolean;
  limits: RouteLimits;
  /** When National Highways last changed it, ISO date. */
  changed: string;
  /** The motorway stretches it runs along: with one of them closed it leads nowhere. */
  uses: string[];
  lines: [lon: number, lat: number][][];
}

/** data/diversions.json: which runs have a route. The page reads it when the first card of a closed road opens. */
export interface RouteIndex {
  /** Of all files together: they are served from /diversions/<version>/, so a withdrawn route is not found again. */
  version: string;
  /** When National Highways last edited its data, and when it was read: ISO dates. */
  edited: string;
  read: string;
  /** The run, as `runKey` writes it, to its file. */
  routes: Record<string, string>;
}
