import { FONT } from './font.ts';

/** A code such as `[hca1]` stands for a symbol. What they look like is not known, so all are drawn the same. */
const CODE = /\[[a-z]+\d+\]/gi;
const SYMBOL: unique symbol = Symbol('symbol');
type Cell = string | typeof SYMBOL;
const TRIANGLE = [0, 4, 4, 10, 10, 17, 31, 0, 0];

/** Dots from one character, or one line, to the next. */
const ACROSS = 6;
const DOWN = 10;
/** For the 3% of signs that don't say how large they are: the most common small sign. */
const UNKNOWN_SIZE = { rows: 2, cols: 12 };

/** One entry for each place on the board that the line takes. */
function cells(line: string): Cell[] {
  return line
    .trim()
    .split(new RegExp(`(${CODE.source})`, 'i'))
    .flatMap((part, i): Cell[] => (i % 2 === 1 ? [SYMBOL] : [...part]));
}

const glyph = (cell: Cell): readonly number[] =>
  cell === SYMBOL ? TRIANGLE : (FONT.get(cell) ?? FONT.get('?')!);

/**
 * The dots that are lit. `rows` and `cols` count characters. A message that does not fit the sign, or a sign
 * without a size, gets a larger board: the words are the point, and none may be lost.
 */
export function boardDots(lines: string[], size: string | null): { cols: number; rows: number; lit: [x: number, y: number][] } {
  const [, rows, cols] = /^(\d+)x(\d+)/.exec(size ?? '') ?? [];
  const text = lines.map(cells);
  const board = {
    rows: Math.max(Number(rows ?? 0) || UNKNOWN_SIZE.rows, text.length),
    cols: Math.max(Number(cols ?? 0) || UNKNOWN_SIZE.cols, ...text.map(line => line.length)),
  };
  const lit: [number, number][] = [];
  text.forEach((line, row) => {
    const start = Math.floor((board.cols - line.length) / 2);
    line.forEach((cell, col) =>
      glyph(cell).forEach((dots, y) => {
        for (let x = 0; x < 5; x++) if (dots & (16 >> x)) lit.push([(start + col) * ACROSS + x, row * DOWN + y]);
      }),
    );
  });
  return { ...board, lit };
}

/** What a screen reader hears. */
export function boardText(lines: string[]): string {
  return lines
    .map(line => line.replace(CODE, ' symbol ').replace(/\s+/g, ' ').trim())
    .filter(line => line !== '')
    .join(', ');
}

type Dots = ReturnType<typeof boardDots>;

/** The housing around the lamps, in dots. */
const RIM = 2;
const MARGIN = 3;
const EDGE = RIM + MARGIN;

/** The whole board with its housing, in dots. */
export const boardSize = ({ cols, rows }: Pick<Dots, 'cols' | 'rows'>): { width: number; height: number } => ({
  width: cols * ACROSS - 1 + 2 * EDGE,
  height: rows * DOWN - 1 + 2 * EDGE,
});

const lamps = new Map<string, HTMLCanvasElement>();

/** One lamp, drawn once for each colour and size. A board is then filled with it: far quicker than thousands of circles. */
function lamp(colour: string, px: number): HTMLCanvasElement {
  const key = `${colour} ${px}`;
  let tile = lamps.get(key);
  if (!tile) {
    tile = document.createElement('canvas');
    tile.width = tile.height = px;
    const g = tile.getContext('2d');
    if (g) {
      g.fillStyle = colour;
      if (px < 3) g.fillRect(0, 0, px, px);
      else {
        // Pixel by pixel: a circle this small, left to the browser, can come out as a star.
        for (let x = 0; x < px; x++) {
          for (let y = 0; y < px; y++) {
            const far = Math.hypot(x + 0.5 - px / 2, y + 0.5 - px / 2);
            g.globalAlpha = Math.min(1, Math.max(0, px * 0.44 + 0.5 - far));
            g.fillRect(x, y, 1, 1);
          }
        }
      }
    }
    lamps.set(key, tile);
  }
  return tile;
}

/** Sizes the canvas and draws the board on it. `dotPx` is a whole number of the canvas's own pixels, so the dots stay sharp. */
export function drawBoard(canvas: HTMLCanvasElement, dots: Dots, dotPx: number): void {
  const { width, height } = boardSize(dots);
  canvas.width = width * dotPx;
  canvas.height = height * dotPx;
  const g = canvas.getContext('2d');
  if (!g) return;
  const box = (colour: string, x: number, y: number, w: number, h: number): void => {
    g.fillStyle = colour;
    g.fillRect(x * dotPx, y * dotPx, w * dotPx, h * dotPx);
  };
  box('#5B6168', 0, 0, width, height);
  box('#7D848B', 0, 0, width, RIM / 2);
  box('#43484E', 0, height - RIM / 2, width, RIM / 2);
  box('#111111', RIM, RIM, width - 2 * RIM, height - 2 * RIM);

  g.translate(EDGE * dotPx, EDGE * dotPx);
  g.fillStyle = g.createPattern(lamp('#211C14', dotPx), 'repeat')!;
  g.fillRect(0, 0, (width - 2 * EDGE) * dotPx, (height - 2 * EDGE) * dotPx);
  g.beginPath();
  for (const [x, y] of dots.lit) g.rect(x * dotPx, y * dotPx, dotPx, dotPx);
  g.fillStyle = g.createPattern(lamp('#FFB21E', dotPx), 'repeat')!;
  g.fill();
}
