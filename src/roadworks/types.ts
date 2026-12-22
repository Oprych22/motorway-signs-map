/** What the works do to drivers. Works that do less are not shown. */
export type RoadworkKind = 'closed' | 'lights' | 'stop-go' | 'lane';

/** One permit's works, going on now. The page reads these as they are. */
export interface Roadwork {
  /** The permit's reference: "GP00741185620-02". */
  ref: string;
  kind: RoadworkKind;
  lat: number;
  lon: number;
  /** Street Manager writes these in capitals; they are kept as they came. */
  street: string;
  town: string;
  /** Whose works they are: "CADENT GAS LIMITED". */
  who: string;
  /** When they began. */
  since: string;
  /** The last day that they are planned for, in the UK: `2026-12-11`. */
  until: string;
}

/** What one message says about a permit. */
export interface Change {
  ref: string;
  /** Sorts by when it happened: the time of the event, then its number. */
  version: string;
  /** null: not going on, or nothing that holds drivers up. */
  work: Roadwork | null;
}

/** `live/roadworks/<cell>.json` */
export interface CellFile {
  /** As in the index, which can be newer than a cached copy of this file. */
  hash: string;
  works: Roadwork[];
}

/** `live/roadworks/index.json` */
export interface RoadworksIndex {
  generatedAt: string;
  /** When Street Manager last sent anything that matters; null: never yet. */
  heardAt: string | null;
  /** By cell, only those with works. */
  cells: Record<string, string>;
}
