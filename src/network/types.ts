/** The OpenStreetMap extract written by tools/roads/extract.py. */
export interface Extract {
  osmDate: string;
  ways: ExtractWay[];
  nodes: Record<string, [lat: number, lon: number]>;
  /** Junction number by node id. Which road it belongs to comes from the ways through the node. */
  junctions: Record<string, string>;
}

export interface ExtractWay {
  id: number;
  kind: 'motorway' | 'link';
  refs: string[];
  /** When true, `nodes` is in the direction of travel. */
  oneway: boolean;
  nodes: number[];
}

/** One carriageway of a motorway from one junction to the next. */
export interface Stretch {
  /** e.g. `M6/northbound/J41-J42` */
  id: string;
  road: string;
  direction: string;
  /** `J41`, or a road name at a motorway's end. */
  from: string;
  to: string;
  km: number;
  line: [lat: number, lon: number][];
  /** Ids of the stretches reachable from its end. */
  next: string[];
}

export interface Network {
  osmDate: string;
  stretches: Stretch[];
}
