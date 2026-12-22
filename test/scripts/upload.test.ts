import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { hasRoadworks, production, staging } from '../../infra/config.ts';
import { withoutProductionSite, withoutStagingHistory } from './without-site.ts';

const FAKE_AWS = `#!/usr/bin/env bash
case "$1 $2" in
  'sts get-caller-identity') echo 123456789012 ;;
  's3api list-objects-v2') if [[ "$*" == *diversions/* ]]; then echo "$ROUTES_THERE"; else echo "$TILE_SIZE"; fi ;;
  's3 cp')
    echo "$*" >> "$AWS_LOG"
    if [ -n "$FAIL_ON" ] && [[ "$*" == *"$FAIL_ON"* ]]; then exit 1; fi ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
`;
// Stands in for the build: writes the files that Vite would.
const FAKE_NPM = `#!/usr/bin/env bash
[ "$*" = 'run build:web' ] || exit 9
[ -z "$FAIL_BUILD" ] || exit 1
mkdir -p web/dist/assets 'web/dist/fonts/Overpass SemiBold'
for file in index.html 404.html robots.txt sitemap.xml facts.jsonld share.png icon.svg supported.js licenses.md assets/index-abc.js assets/index-abc.css assets/a.woff2 \\
  assets/a.woff assets/junctions-abc.json 'fonts/Overpass SemiBold/0-255.pbf' $EXTRA; do echo x > "web/dist/$file"; done
echo "$ROADWORKS" > built-with-roadworks
`;

/**
 * A copy of the project with only what the scripts touch, so that a test never writes to the real one. With
 * `productionSite: false` its infra/config.ts gives production no website, with `stagingHistory: false` staging no history.
 */
function project({ productionSite = true, stagingHistory = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'upload-'));
  for (const folder of ['scripts', 'web', 'bin', 'data', 'tiles']) mkdirSync(join(dir, folder));
  for (const script of ['deploy-site.sh', 'upload-tiles.sh']) copyFileSync(`scripts/${script}`, join(dir, 'scripts', script));
  copyFileSync('data/tiles.json', join(dir, 'data', 'tiles.json'));
  writeFileSync(join(dir, 'data', 'diversions.json'), JSON.stringify({ version: 'abc123', routes: { a: 'a.json', b: 'b.json' } }));
  for (const link of [...(productionSite && stagingHistory ? ['infra'] : []), 'src', 'node_modules', 'package.json']) symlinkSync(resolve(link), join(dir, link));
  if (!productionSite) withoutProductionSite(dir);
  if (!stagingHistory) withoutStagingHistory(dir);
  for (const [name, text] of [['aws', FAKE_AWS], ['npm', FAKE_NPM]] as const) {
    writeFileSync(join(dir, 'bin', name), text);
    chmodSync(join(dir, 'bin', name), 0o755);
  }
  const run = (script: string, args: string[], env: Record<string, string> = {}) => {
    const log = join(dir, 'calls.log');
    const { status, stdout, stderr } = spawnSync('bash', [join(dir, 'scripts', script), ...args], {
      encoding: 'utf8',
      env: {
        ...process.env, FAIL_ON: '', FAIL_BUILD: '', EXTRA: '', TILE_SIZE: String(TILES.bytes), ROUTES_THERE: '2', ...env, AWS_LOG: log, PATH: `${dir}/bin:${process.env.PATH}`,
      },
    });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    return { status, output: stdout + stderr, calls };
  };
  return { dir, run };
}

const TILES = JSON.parse(readFileSync('data/tiles.json', 'utf8')) as { file: string; bytes: number };
const BUCKET = 's3://motorway-signs-staging-site-123456789012';
const callFor = (calls: string[], key: string) => calls.find(c => c.includes(`${BUCKET}/${key} `) || c.endsWith(`${BUCKET}/${key}`)) ?? '';

describe('deploy-site.sh', () => {
  const { status, output, calls } = project().run('deploy-site.sh', ['staging']);

  test('builds the page and uploads every file once, hashed ones first and index.html last', () => {
    expect(output).toContain('https://signs-staging.bromputers.co.uk');
    expect(status).toBe(0);
    expect(calls).toHaveLength(15);
    const hashed = calls.map(c => c.includes(`${BUCKET}/assets/`));
    expect(hashed).toEqual([...Array<boolean>(5).fill(true), ...Array<boolean>(10).fill(false)]);
    expect(calls.at(-1)).toBe(callFor(calls, 'index.html'));
  });

  test('hashed files are kept for a year, the page is asked for again after a minute', () => {
    for (const call of calls)
      expect(call).toContain(`--cache-control public, max-age=${
        call.includes('/assets/') ? '31536000, immutable' : call.includes('/fonts/') ? '86400' : '60'} `);
  });

  test.each([
    ['index.html', 'text/html; charset=utf-8'],
    ['assets/index-abc.js', 'text/javascript; charset=utf-8'],
    ['assets/index-abc.css', 'text/css; charset=utf-8'],
    ['assets/junctions-abc.json', 'application/json'],
    ['assets/a.woff2', 'font/woff2'],
    ['robots.txt', 'text/plain; charset=utf-8'],
    ['sitemap.xml', 'application/xml; charset=utf-8'],
    // Not a type that others would guess; as octet-stream, with nosniff, nobody would read it.
    ['facts.jsonld', 'application/ld+json'],
    ['share.png', 'image/png'],
    ['icon.svg', 'image/svg+xml'],
    // One of the types that CloudFront compresses; application/x-protobuf is not.
    ['fonts/Overpass SemiBold/0-255.pbf', 'application/protobuf'],
  ])('%s is sent as %s', (key, type) => {
    expect(callFor(calls, key)).toContain(`--content-type ${type} `);
  });

  test("production's page goes to production's bucket", () => {
    const { status, output, calls } = project().run('deploy-site.sh', ['production']);
    expect(output).toContain('https://signs.bromputers.co.uk');
    expect(status).toBe(0);
    expect(calls.at(-1)).toContain('s3://motorway-signs-production-site-123456789012/index.html');
    expect(calls.join('\n')).not.toContain('staging');
  });

  test('a failed upload stops it before index.html, so the old page stays whole', () => {
    const failed = project().run('deploy-site.sh', ['staging'], { FAIL_ON: 'index-abc.js' });
    expect(failed.status).not.toBe(0);
    expect(callFor(failed.calls, 'index.html')).toBe('');
  });

  test('a failed build uploads nothing', () => {
    const failed = project().run('deploy-site.sh', ['staging'], { FAIL_BUILD: '1' });
    expect(failed.status).not.toBe(0);
    expect(failed.calls).toEqual([]);
  });

  test.each([['missing', 'None'], ['of another size', '12']])('a tile file that is %s uploads nothing', (_name, size) => {
    const failed = project().run('deploy-site.sh', ['staging'], { TILE_SIZE: size });
    expect(failed.status).toBe(1);
    expect(failed.output).toContain(`tiles/${TILES.file}`);
    expect(failed.output).toContain('upload-tiles.sh staging');
    expect(failed.calls).toEqual([]);
  });

  test('the page is built to speak of local roadworks only where there are any', () => {
    for (const [env, config] of Object.entries({ staging, production })) {
      const made = project();
      expect(made.run('deploy-site.sh', [env]).status).toBe(0);
      expect(readFileSync(join(made.dir, 'built-with-roadworks'), 'utf8').trim()).toBe(String(hasRoadworks(config)));
    }
  });

  test.each([[true, 'public, max-age=60 '], [false, undefined]])('the page of problem areas goes up only with a history: %s', (stagingHistory, cached) => {
    const { status, calls } = project({ stagingHistory }).run('deploy-site.sh', ['staging'], { EXTRA: 'problem-areas.html' });
    expect(status).toBe(0);
    expect(callFor(calls, 'problem-areas.html')).toEqual(cached ? expect.stringContaining(cached) : '');
    expect(calls.at(-1)).toBe(callFor(calls, 'index.html'));
  });

  test('the emergency routes go up once for each version, before anything of the page', () => {
    const { status, calls } = project().run('deploy-site.sh', ['staging'], { ROUTES_THERE: '1' }); // one was cut off last time
    expect(status).toBe(0);
    expect(calls).toHaveLength(17); // the two routes, then the page
    const keys = calls.slice(0, 2).map(c => /diversions\/abc123\/\w\.json /.exec(c)?.[0]).sort();
    expect(keys).toEqual(['diversions/abc123/a.json ', 'diversions/abc123/b.json ']);
    for (const call of calls.slice(0, 2)) {
      expect(call).toContain('--cache-control public, max-age=31536000, immutable ');
      expect(call).toContain('--content-type application/json ');
    }
  });

  test('an emergency route that fails to go up stops it before the page', () => {
    const failed = project().run('deploy-site.sh', ['staging'], { ROUTES_THERE: '0', FAIL_ON: 'b.json' });
    expect(failed.status).not.toBe(0);
    expect(failed.calls.join()).not.toContain('/assets/');
  });

  test('a file of a kind it does not know uploads nothing', () => {
    const failed = project().run('deploy-site.sh', ['staging'], { EXTRA: 'assets/z.exe' });
    expect(failed.status).not.toBe(0);
    expect(failed.output).toContain('z.exe');
    expect(failed.calls).toEqual([]);
  });
});

describe('upload-tiles.sh', () => {
  const tiles = (content: string, change: object = {}) => {
    const made = project();
    const hash = createHash('sha256').update(content).digest('hex').slice(0, 12);
    const about = { file: `roads-${hash}.pmtiles`, bytes: content.length, ...change };
    writeFileSync(join(made.dir, 'data/tiles.json'), JSON.stringify(about));
    writeFileSync(join(made.dir, 'tiles', about.file), content);
    return { ...made, file: about.file };
  };

  test('uploads the file that data/tiles.json names, for a year', () => {
    const { run, dir, file } = tiles('roads');
    const { status, calls } = run('upload-tiles.sh', ['staging', join(dir, 'tiles')]);
    expect(status).toBe(0);
    expect(calls).toHaveLength(1);
    expect(callFor(calls, `tiles/${file}`)).toContain('--cache-control public, max-age=31536000, immutable ');
    expect(calls[0]).toContain('--content-type application/octet-stream ');
  });

  test('refuses a file whose content does not match its name', () => {
    const { run, dir } = tiles('roads', { file: 'roads-000000000000.pmtiles' });
    const { status, output, calls } = run('upload-tiles.sh', ['staging', join(dir, 'tiles')]);
    expect(status).toBe(1);
    expect(output).toMatch(/does not match/);
    expect(calls).toEqual([]);
  });

  test("production's tiles go to production's bucket", () => {
    const { run, dir, file } = tiles('roads');
    const { status, calls } = run('upload-tiles.sh', ['production', join(dir, 'tiles')]);
    expect(status).toBe(0);
    expect(calls).toEqual([expect.stringContaining(`s3://motorway-signs-production-site-123456789012/tiles/${file}`)]);
  });

  test('says where it looked when the file is missing', () => {
    const { run, file } = tiles('roads');
    const { status, output } = run('upload-tiles.sh', ['staging', '/nowhere']);
    expect(status).toBe(1);
    expect(output).toContain(`/nowhere/${file}`);
  });
});

describe.each(['deploy-site.sh', 'upload-tiles.sh'])('%s', script => {
  test('never deletes or copies whole folders', () => {
    expect(readFileSync(`scripts/${script}`, 'utf8')).not.toMatch(/s3 (rm|sync|mv)|--delete|--recursive/);
  });

  test('refuses an environment with no site, and anything else', () => {
    const { run } = project({ productionSite: false });
    const production = run(script, ['production']);
    expect(production.status).toBe(1);
    expect(production.output).toMatch(/production has no site/);
    for (const args of [[], ['prod']]) expect(run(script, args).status).toBe(2);
    expect(production.calls).toEqual([]);
  });
});
