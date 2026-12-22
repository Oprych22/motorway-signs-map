/**
 * Draws web/public/share.png, the picture that a shared link shows: the map itself with the signs of the saved capture, the name
 * above it and one real board. Only needed again when the look of the map changes.
 *
 * Usage: npm run recorded-signs && npm run build:web && npx tsx e2e/share-image.ts (needs Chromium, Playwright's own or the one in CHROME,
 * and the road tiles in ~/.cache/signs-osm/tiles, tools/tiles/README.md)
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('..', import.meta.url));
const TYPES: Record<string, string> = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml' };

const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url ?? '/', 'http://x').pathname);
  const live = /^\/live\/(latest|traffic|issues)\.json$/.exec(path)?.[1];
  const file = live ? `${root}.local/live/${live === 'latest' ? 'recording' : live}-0.json`
    : path.startsWith('/live/') ? `${root}.local${path}`
      : path.startsWith('/tiles/') ? `${homedir()}/.cache/signs-osm${path}`
        : `${root}web/dist${path === '/' ? '/index.html' : path}`;
  try {
    let body: Buffer = readFileSync(file);
    if (live) body = Buffer.from(body.toString('utf8').replaceAll('@now@', new Date().toISOString()));
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
    const headers = { 'Content-Type': TYPES[path === '/' ? 'html' : path.split('.').at(-1)!] ?? 'application/octet-stream' };
    if (range) response.writeHead(206, { ...headers, 'Content-Range': `bytes ${range[1]}-${range[2]}/${body.length}` }).end(body.subarray(Number(range[1]), Number(range[2]) + 1));
    else response.writeHead(200, headers).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));

const browser = await chromium.launch(process.env['CHROME'] ? { executablePath: process.env['CHROME'] } : {});
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, colorScheme: 'light' });
await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/#map=6.6/52.55/-2.6`);
await page.locator('#newest canvas').first().waitFor();
await page.addStyleTag({ content: `
  header :is(nav, p, #theme), #sheet, #timebar, .zoom, footer a:last-child { display: none !important; }
  header { padding: 1.4rem 2.5rem 1.2rem; gap: 0 1.5rem; }
  .mark { width: 5rem; }
  h1 { font-size: 3.5rem; }
  #map { right: 0 !important; }
  footer { padding-inline: 2.5rem; font-size: 1rem; }
  #shared { position: absolute; left: 2.5rem; top: 2.5rem; z-index: 5; width: 26rem; padding: 1.5rem; border: 1px solid var(--rule); background: var(--panel); }
  #shared p { margin: 0 0 1.5rem; font-size: 2rem; font-weight: 800; line-height: 1.2; text-wrap: balance; }
  #shared canvas { display: block; zoom: 2.4; }
` });
await page.evaluate(() => {
  const box = document.createElement('div');
  box.id = 'shared';
  const words = document.createElement('p');
  words.textContent = "What the signs on England's motorways say";
  const board = [...document.querySelectorAll<HTMLCanvasElement>('#newest canvas')].find(canvas => /queue/i.test(canvas.getAttribute('aria-label') ?? ''))
    ?? document.querySelector<HTMLCanvasElement>('#newest canvas')!;
  box.append(words, board);
  document.querySelector('main')!.append(box);
  window.dispatchEvent(new Event('resize'));
});
await page.waitForTimeout(4000); // the map has no sign of having finished
await page.screenshot({ path: `${root}web/public/share.png` });
await browser.close();
server.close();
