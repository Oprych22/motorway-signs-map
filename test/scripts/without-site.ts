import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Writes `<dir>/infra/config.ts`: the real one, but production without a website, as it was until 2026-12-18. The scripts
 * read the config with `npx tsx` from where they are run, so a copy of the project with this file tests what they do
 * for an environment with no site. `<dir>` needs `src` and `node_modules` beside it for the config's own imports.
 */
export function withoutProductionSite(dir: string): void {
  const real = readFileSync('infra/config.ts', 'utf8');
  const changed = real.replace(/(export const production: EnvConfig = \{[^]*?\n {2})site: \{[^]*?\n {2}\},/, '$1site: null,');
  if (changed === real) throw new Error("withoutProductionSite: production's site is not where it was in infra/config.ts");
  mkdirSync(join(dir, 'infra'), { recursive: true });
  writeFileSync(join(dir, 'infra', 'config.ts'), changed);
}

/** Writes `<dir>/infra/config.ts`: the real one, but staging with its history switched off. */
export function withoutStagingHistory(dir: string): void {
  const real = readFileSync('infra/config.ts', 'utf8');
  const changed = real.replace(/(export const staging: EnvConfig = \{[^]*?\n {2}history: )true,/, '$1false,');
  if (changed === real) throw new Error("withoutStagingHistory: staging's history is not where it was in infra/config.ts");
  mkdirSync(join(dir, 'infra'), { recursive: true });
  writeFileSync(join(dir, 'infra', 'config.ts'), changed);
}
