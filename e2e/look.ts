import type { Page } from '@playwright/test';

const COLOURS = {
  motorway: [0x1f, 0x4e, 0x9c],
  nightMotorway: [0x6f, 0x9b, 0xe6],
  amber: [0xff, 0xb2, 0x1e],
  /** Trouble bands by day, at full strength: faded ones are not counted. */
  alert: [0xc8, 0x10, 0x2e],
  /** Junction boxes, and the letters on the map. */
  ink: [0x1b, 0x1e, 0x24],
} as const;
export type Seen = Record<keyof typeof COLOURS, number>;

const pictured = new WeakSet<Page>();
export const hasPicture = (page: Page): boolean => pictured.has(page);

/** How many pixels of each colour can be seen where the map is: what a visitor sees, not what the code believes. Without the time bar, whose graph is as red as the bands. */
export async function seenOnMap(page: Page): Promise<Seen> {
  pictured.add(page);
  const { x, y, width, height } = (await page.locator('#map').boundingBox())!;
  // Whole pixels inside it: a row of the blue header would count as motorway.
  const [left, top] = [Math.ceil(x), Math.ceil(y)];
  const clip = { x: left, y: top, width: Math.floor(x + width) - left, height: Math.floor(y + height) - top };
  const bar = await page.locator('#timebar').boundingBox();
  const picture = (await page.screenshot({ clip })).toString('base64');
  // Node cannot read pictures, and a browser is at hand.
  return page.evaluate(
    async ({ picture, colours, clip, bar }) => {
      const bytes = Uint8Array.from(atob(picture), c => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = [image.width, image.height];
      const g = canvas.getContext('2d')!;
      g.drawImage(image, 0, 0);
      const scale = image.width / clip.width;
      if (bar) g.clearRect((bar.x - clip.x) * scale, (bar.y - clip.y) * scale, bar.width * scale, bar.height * scale);
      const { data } = g.getImageData(0, 0, image.width, image.height);
      const count = (colour: readonly number[]): number => {
        let found = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (colour.every((part, c) => Math.abs(data[i + c]! - part) < 6)) found += 1;
        }
        return found;
      };
      return Object.fromEntries(Object.entries(colours).map(([name, colour]) => [name, count(colour)])) as Seen;
    },
    { picture, colours: COLOURS, clip, bar },
  );
}
