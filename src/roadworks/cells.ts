// Used by the web page too, so nothing from Node in here.

/** Cells of the map, a file each: one degree wide and half a degree high, about 68 by 56 km. */
const WIDE = 1;
const HIGH = 0.5;

/** The cell's south-west corner: "52.5_-2". */
export const cellOf = (lat: number, lon: number): string => name(Math.floor(lat / HIGH), Math.floor(lon / WIDE));
const name = (row: number, column: number): string => `${row * HIGH}_${column * WIDE}`;

/** Every cell that a part of the map touches. */
export function cellsIn(box: { south: number; north: number; west: number; east: number }): string[] {
  const cells: string[] = [];
  for (let row = Math.floor(box.south / HIGH); row * HIGH <= box.north; row++) {
    for (let column = Math.floor(box.west / WIDE); column * WIDE <= box.east; column++) cells.push(name(row, column));
  }
  return cells;
}
