import { describe, expect, it } from 'vitest';
import { boardDots, boardText } from '../../web/src/board.ts';
import { FONT } from '../../web/src/font.ts';

type Dots = ReturnType<typeof boardDots>;

/** The character cells of one row of the board, each as nine strings of dots. */
function cells(dots: Dots, row = 0): string[] {
  const lit = new Set(dots.lit.map(([x, y]) => `${x},${y}`));
  return Array.from({ length: dots.cols }, (_, col) =>
    Array.from({ length: 9 }, (_, y) =>
      Array.from({ length: 5 }, (_, x) => (lit.has(`${col * 6 + x},${row * 10 + y}`) ? '#' : '.')).join(''),
    ).join('\n'),
  );
}

const alone = (character: string): string => cells(boardDots([character], '1x1 Characters'))[0]!;
const TRIANGLE = ['.....', '..#..', '..#..', '.#.#.', '.#.#.', '#...#', '#####', '.....', '.....'].join('\n');

describe('the font', () => {
  it('has the 95 printable characters, each nine rows of five dots', () => {
    expect([...FONT.keys()].join('')).toBe(Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join(''));
    for (const rows of FONT.values()) {
      expect(rows).toHaveLength(9);
      expect(rows.every(row => row >= 0 && row < 32)).toBe(true);
    }
  });

  it('draws an A as X11 6x10 does', () => {
    expect(FONT.get('A')).toEqual([4, 10, 17, 17, 31, 17, 17, 0, 0]);
  });
});

describe('boardDots', () => {
  it('has the rows and columns of the sign', () => {
    expect(boardDots(['M5'], '4x15 Characters')).toMatchObject({ rows: 4, cols: 15 });
    expect(boardDots([], '2x12 Characters')).toEqual({ rows: 2, cols: 12, lit: [] });
  });

  it('puts each line in the middle', () => {
    const used = cells(boardDots(['', 'ABC'], '2x7 Characters'), 1).map(cell => cell.includes('#'));
    expect(used).toEqual([false, false, true, true, true, false, false]);
  });

  it('grows for a message that is longer or has more lines than the sign', () => {
    const dots = boardDots(['ABCDEF', 'B', 'C'], '2x4 Characters');
    expect(dots).toMatchObject({ rows: 3, cols: 6 });
    expect(cells(dots)).toEqual([...'ABCDEF'].map(alone));
    expect(cells(dots, 2).some(cell => cell === alone('C'))).toBe(true);
  });

  it.each([null, 'unknown', '0x0'])('fits the message when the size is %s', size => {
    const line = 'A LINE OF TWENTY-FOUR CH';
    expect(boardDots([line, 'B', 'C'], size)).toMatchObject({ rows: 3, cols: 24 });
    expect(cells(boardDots([line, 'B', 'C'], size))).toEqual([...line].map(alone));
  });

  it('gives a symbol code one cell, drawn as a triangle, known or not', () => {
    expect(cells(boardDots(['[hca1]A[zz9]'], '1x3 Characters'))).toEqual([TRIANGLE, alone('A'), TRIANGLE]);
  });

  it('draws a question mark for a character the font does not have', () => {
    expect(alone('é')).toBe(alone('?'));
    expect(alone('🚧')).toBe(alone('?'));
  });

  it('draws < and & as they were typed', () => {
    const line = '<b>&amp;';
    expect(cells(boardDots([line], '1x8 Characters'))).toEqual([...line].map(alone));
  });
});

describe('boardText', () => {
  it('reads the lines one after the other', () => expect(boardText(['QUEUE', 'AFTER JCT'])).toBe('QUEUE, AFTER JCT'));

  it('reads every symbol code as "symbol"', () => expect(boardText(['[hca1]M25 [zz9]', 'J9'])).toBe('symbol M25 symbol, J9'));

  it('leaves < and & as typed, and empty lines out', () => expect(boardText(['<b>A & B</b>', ' '])).toBe('<b>A & B</b>'));
});
