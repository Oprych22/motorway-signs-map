import { createReadStream, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Connect, type Plugin } from 'vite';
import { PAGES, siteFiles } from './site-files.ts';

const root = fileURLToPath(new URL('.', import.meta.url));
const engine = fileURLToPath(new URL('../node_modules/maplibre-gl/src/', import.meta.url));
const WORKER = 'virtual:map-worker-url';

/**
 * Builds MapLibre from the TypeScript it ships, not from its two finished files. Those carry the code
 * that page and worker share twice: 455 KB gzipped for the pair, over our limit of 400 KB for the
 * whole page. Built together, the shared part is one file that both load.
 */
function mapEngine(): Plugin {
  let serving = false;
  let worker = '';
  return {
    name: 'map-engine',
    enforce: 'pre',
    configResolved(config) {
      serving = config.command === 'serve';
    },
    buildStart() {
      if (!serving) worker = this.emitFile({ type: 'chunk', id: `${engine}source/worker.ts`, name: 'map-worker' });
    },
    resolveId(id) {
      if (id === 'maplibre-gl') return `${engine}index.ts`;
      return id === WORKER ? `\0${WORKER}` : null;
    },
    load(id) {
      if (id !== `\0${WORKER}`) return null;
      return `export default ${serving ? JSON.stringify(`/@fs${engine}source/worker.ts`) : `import.meta.ROLLUP_FILE_URL_${worker}`};`;
    },
  };
}

/** `npm run dev:web` only: the tiles and the live files made from a recording, which are kept outside this folder. */
function localData(): Plugin {
  const from = (folder: string): Connect.NextHandleFunction => (request, response, next) => {
    const path = `${folder}/${basename(request.url ?? '')}`;
    const size = statSync(path, { throwIfNoEntry: false })?.size;
    if (size === undefined) return next();
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    const start = Number(range?.[1] ?? 0);
    const end = Math.min(range?.[2] ? Number(range[2]) : size - 1, size - 1);
    response.statusCode = range ? 206 : 200;
    if (range) response.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    response.setHeader('Content-Length', end - start + 1);
    createReadStream(path, { start, end }).pipe(response);
  };
  const live = fileURLToPath(new URL('../.local/live', import.meta.url));
  // Two recordings in turn, a minute each, as tools/home-preview/replay.sh does for the preview.
  const replay = (name: string): Connect.NextHandleFunction => (_request, response) => {
    const now = new Date();
    const recording = readFileSync(`${live}/${name}-${now.getUTCMinutes() % 2}.json`, 'utf8');
    response.setHeader('Content-Type', 'application/json');
    response.end(recording.replaceAll('@now@', `${now.toISOString().slice(0, 17)}00Z`));
  };
  return {
    name: 'local-data',
    configureServer(server) {
      server.middlewares.use('/tiles', from(`${homedir()}/.cache/signs-osm/tiles`));
      server.middlewares.use('/live/latest.json', replay('recording'));
      server.middlewares.use('/live/traffic.json', replay('traffic'));
      server.middlewares.use('/live/issues.json', replay('issues'));
      // Made by `npm run roadworks -- preview`.
      server.middlewares.use('/live/roadworks/index.json', (_request, response) => {
        response.setHeader('Content-Type', 'application/json');
        response.end(readFileSync(`${live}/roadworks/recorded.json`, 'utf8').replaceAll('@now@', new Date().toISOString()));
      });
      server.middlewares.use('/live/roadworks', from(`${live}/roadworks`));
      server.middlewares.use('/live', from(live));
      server.middlewares.use('/diversions', from(fileURLToPath(new URL('../data/diversions', import.meta.url))));
      // Made by `npm run history -- build`. Only names as the history job writes them, so nothing else can be reached.
      server.middlewares.use('/history', (request, response) => {
        const name = /^\/((?:replay\/\d{4}-\d\d-\d\d\/)?[\w-]+\.json)(?:\?|$)/.exec(request.url ?? '')?.[1];
        const path = name && fileURLToPath(new URL(`../.local/history/${name}`, import.meta.url));
        // A missing file is missing, as on the site: Vite would answer with the page.
        if (!path || !statSync(path, { throwIfNoEntry: false })) {
          response.statusCode = 404;
          response.end();
          return;
        }
        response.setHeader('Content-Type', 'application/json');
        createReadStream(path).pipe(response);
      });
    },
  };
}

export default defineConfig({
  root,
  plugins: [mapEngine(), localData(), siteFiles()],
  // MapLibre's classes are written for TypeScript's older rule: a field that is only declared sets nothing.
  oxc: { typescript: { removeClassFieldsWithoutInitializer: true }, assumptions: { setPublicClassFields: true } },
  build: {
    // The oldest browsers that have what PMTiles and MapLibre call; public/supported.js turns older ones away.
    target: ['chrome100', 'firefox114', 'safari15.4'],
    outDir: 'dist',
    emptyOutDir: true,
    rolldownOptions: { input: [...PAGES.map(({ file }) => file), '404.html'].map(page => `${root}${page}`) },
    license: { fileName: 'licenses.md' }, // the notices that the packages ask to be passed on
    chunkSizeWarningLimit: 700, // kB before gzip; the map engine is one large piece
  },
});
