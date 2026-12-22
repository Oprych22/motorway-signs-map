import { build } from 'vite';
import { fileURLToPath } from 'node:url';
import { PAGE } from './site.ts';

/** Runs once before all tests: a fresh build of the page, so they never test an old one. */
export default async function buildPage(): Promise<void> {
  await build({
    configFile: fileURLToPath(new URL('../web/vite.config.ts', import.meta.url)),
    build: { outDir: PAGE },
    logLevel: 'warn',
  });
}
