/** One electronic motorway sign and what it says. */
export interface Sign {
  /** National Highways' identifier, e.g. `M5/8444B`. */
  id: string;
  road: string;
  direction: string;
  /** e.g. `M5 northbound between J19 and J18` */
  place: string;
  lat: number;
  lon: number;
  /** e.g. `2x16 Characters`; about 3% of signs have none. */
  size: string | null;
  /** `instructionOrMessage`, `travelTime` or `situationWarning`. */
  type: string;
  /** Empty when the sign is blank. */
  lines: string[];
  /** When the message was last set, as National Highways wrote it (UTC). */
  setAt: string;
}
