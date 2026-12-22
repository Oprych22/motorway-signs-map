import type { Map, StyleImageMetadata } from 'maplibre-gl';

/** Drawn at three times its size, so it stays sharp on phones. */
const RATIO = 3;

/** `roundRect` by hand: Firefox and Safari got their own long after the rest of what the map needs. */
export function roundedBox(g: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  g.beginPath();
  g.moveTo(x + radius, y);
  g.arcTo(x + width, y, x + width, y + height, radius);
  g.arcTo(x + width, y + height, x, y + height, radius);
  g.arcTo(x, y + height, x, y, radius);
  g.arcTo(x, y, x + width, y, radius);
  g.closePath();
}

/** Draws a small picture for the map; all sizes, stretch zones included, are in screen pixels. */
export function drawImage(
  map: Map,
  name: string,
  width: number,
  height: number,
  draw: (g: CanvasRenderingContext2D) => void,
  stretch?: { x: [number, number]; y: [number, number]; content: [number, number, number, number] },
): void {
  const canvas = document.createElement('canvas');
  canvas.width = width * RATIO;
  canvas.height = height * RATIO;
  const g = canvas.getContext('2d');
  if (!g || map.hasImage(name)) return;
  g.scale(RATIO, RATIO);
  draw(g);
  const options: Partial<StyleImageMetadata> = { pixelRatio: RATIO };
  if (stretch) {
    const zone = ([a, b]: [number, number]): [number, number][] => [[a * RATIO, b * RATIO]];
    const [left, top, right, bottom] = stretch.content;
    options.stretchX = zone(stretch.x);
    options.stretchY = zone(stretch.y);
    options.content = [left * RATIO, top * RATIO, right * RATIO, bottom * RATIO];
  }
  map.addImage(name, g.getImageData(0, 0, canvas.width, canvas.height), options);
}
