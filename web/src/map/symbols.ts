import type { Map } from 'maplibre-gl';
import type { Weather } from '../../../src/issues/types.ts'; // types only
import { drawImage } from './image.ts';
import type { Theme } from './style.ts';

export type SymbolKind = Weather | 'flood';

/** Screen pixels: the round symbol, and the dotted leader from the road's edge to it. */
export const SYMBOL = 20;
export const LEADER = 12;

/**
 * Ink on paper with an ink rim, as a road atlas prints its symbols; water is the one new colour (DESIGN.md). Late
 * sources are drawn in the grey of stale traffic.
 */
const COLOURS = {
  day: { paper: '#FBFAF5', ink: '#1B1E24', late: '#6E747A', water: '#2C557C', waterPaper: '#DCE8F2' },
  night: { paper: '#1A2433', ink: '#E8ECF2', late: '#8A939D', water: '#9DBFE0', waterPaper: '#24364C' },
} as const;

type Pen = CanvasRenderingContext2D;

const line = (g: Pen, points: [number, number][]): void => {
  g.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? g.moveTo(x, y) : g.lineTo(x, y)));
  g.stroke();
};

/** The drawings, in a 20 by 20 box around the middle (10, 10). */
const GLYPHS: Record<SymbolKind, (g: Pen) => void> = {
  // Three streaks of wind, the top two curling back.
  gusts: g => {
    for (const [y, end] of [[7, 13], [10, 15], [13, 11]] as const) {
      g.beginPath();
      g.moveTo(4.5, y);
      g.lineTo(end, y);
      if (y !== 13) g.arc(end, y - 1.6, 1.6, Math.PI / 2, -Math.PI / 2, true);
      g.stroke();
    }
  },
  // Three level bands, staggered: fog lying on the road.
  fog: g => {
    line(g, [[5, 7], [15, 7]]);
    line(g, [[4, 10], [13, 10]]);
    line(g, [[7, 13], [16, 13]]);
  },
  // A six-armed star.
  snow: g => {
    for (const a of [0, Math.PI / 3, (2 * Math.PI) / 3]) {
      const [dx, dy] = [Math.sin(a) * 5.5, Math.cos(a) * 5.5];
      line(g, [[10 - dx, 10 - dy], [10 + dx, 10 + dy]]);
    }
  },
  // A drop over a frozen surface.
  ice: g => {
    g.beginPath();
    g.moveTo(10, 4.5);
    g.quadraticCurveTo(13.5, 9, 12.4, 10.6);
    g.arc(10, 10.6, 2.4, 0, Math.PI);
    g.quadraticCurveTo(6.5, 9, 10, 4.5);
    g.stroke();
    line(g, [[5, 15], [15, 15]]);
  },
  // Rain falling slantwise.
  rain: g => {
    for (const x of [6.5, 10, 13.5]) line(g, [[x + 1.2, 5.5 + (x === 10 ? 1.5 : 0)], [x - 1.2, 12.5 + (x === 10 ? 1.5 : 0)]]);
  },
  // Two waves.
  flood: g => {
    for (const y of [8.5, 12.5]) {
      g.beginPath();
      g.moveTo(4.5, y);
      for (let x = 4.5; x <= 15.5; x += 0.5) g.lineTo(x, y + Math.sin(((x - 4.5) / 11) * 2 * Math.PI) * 1.3);
      g.stroke();
    }
  },
};

export const SYMBOL_KINDS = Object.keys(GLYPHS) as SymbolKind[];

/** `symbol-<kind>` and `symbol-<kind>-late`, and the leader, for one theme. */
export function addSymbolImages(map: Map, theme: Theme): void {
  const c = COLOURS[theme];
  for (const kind of SYMBOL_KINDS) {
    for (const late of [false, true]) {
      const ink = late ? c.late : kind === 'flood' ? c.water : c.ink;
      const paper = kind === 'flood' && !late ? c.waterPaper : c.paper;
      drawImage(map, `symbol-${kind}${late ? '-late' : ''}`, SYMBOL, SYMBOL, g => {
        g.fillStyle = paper;
        g.strokeStyle = ink;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(10, 10, 8.75, 0, 2 * Math.PI);
        g.fill();
        g.stroke();
        g.lineWidth = 1.4;
        g.lineCap = 'round';
        GLYPHS[kind](g);
      });
    }
  }
  // A thin dotted line, drawn upright: the map turns it to point from the road to the symbol.
  drawImage(map, 'symbol-leader', 2, LEADER, g => {
    g.fillStyle = c.ink;
    for (let y = 0.5; y < LEADER; y += 3) g.fillRect(0.5, y, 1, 1.5);
  });
}
