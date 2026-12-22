import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { activeSources, names, production, stacksOf, staging } from '../../infra/config.ts';
import { SOURCE_NAMES } from '../../src/events/registry.ts';

/** What production's schedule should be, as infra/config.ts says. */
const SCHEDULED = production.scheduleEnabled ? 'ENABLED' : 'DISABLED';
const UNSCHEDULED = production.scheduleEnabled ? 'DISABLED' : 'ENABLED';

/** Stands in for the AWS command line: logs each call, and answers the way the real one prints. */
const FAKE_AWS = `#!/usr/bin/env bash
echo "$*" >> "$AWS_LOG"
case "$1 $2" in
  'cloudformation describe-stacks') case "$*" in
    *CreationTime*) echo "$CREATED" ;; *ReceiverUrl*) echo "$RECEIVER" ;; *) echo "$STACK_STATUS" ;;
  esac ;;
  'lambda invoke')
    for last; do :; done
    echo "$PAYLOAD" > "$last"
    if [ -n "$EXIT_FUNCTION" ] && [[ "$*" == *"--function-name $EXIT_FUNCTION "* ]]; then
      echo "An error occurred (AccessDeniedException)" >&2; exit 3
    fi
    if [ -n "$FAIL_FUNCTION" ] && [[ "$*" == *"--function-name $FAIL_FUNCTION "* ]]; then
      echo '{"errorMessage":"boom"}' > "$last"; echo Unhandled
    else
      echo "$FUNCTION_ERROR"
    fi ;;
  'dynamodb get-item') echo "$META" ;;
  'scheduler get-schedule') echo "$SCHEDULE" ;;
  'sts get-caller-identity') echo 123456789012 ;;
  's3api list-objects-v2')
    case "$*" in
      *history/days.json*) echo "$DAYS_SIZE" ;;
      *history/areas.json*) echo "$AREAS_WRITTEN" ;;
      *live/roadworks/index.json*) echo "$ROADWORKS_SIZE" ;;
      *) echo "$TILE_SIZE" ;;
    esac ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
`;

/** Stands in for curl: the site, with its password. Logs each call, and apart from it what came in on stdin. */
const FAKE_CURL = `#!/usr/bin/env bash
echo "$*" >> "$CURL_LOG"
env >> "$CURL_LOG"
for url; do :; done
out=/dev/null
code=
while [ $# -gt 0 ]; do [ "$1" = --output ] && out=$2; [ "$1" = --write-out ] && code=1; [ "$1" = --config ] && login=$(cat); shift; done
answer() {
  case "$url" in
    */live/latest.json) echo "$LATEST" ;;
    */live/signs-*) echo "$FACTS" ;;
    */live/traffic.json) echo "$TRAFFIC" ;;
    */live/issues.json) echo "$ISSUES" ;;
    */history/days.json) echo "$DAYS" ;;
    */history/areas.json) echo "$AREAS" ;;
    */live/roadworks/index.json) echo "$ROADWORKS" ;;
    *) echo '<!doctype html>' ;;
  esac > "$out"
  [ -z "$code" ] || printf 200
}
if [ "$url" = "$RECEIVER" ]; then printf "$UNSIGNED"; exit 0; fi
if [[ "$url" = */street-manager ]]; then printf "$STREET_MANAGER"; exit 0; fi
if [ -z "\${login:-}" ]; then
  if [ "$url" = "https://$SITE_DOMAIN$OPEN_PATH" ] || [ -n "$OPEN_SITE" ]; then answer
  elif [ -n "$code" ]; then printf "$NO_LOGIN"
  else echo 'curl: (22) The requested URL returned error: 401' >&2; exit 22
  fi
elif [ "$login" = "header = \\"Authorization: Basic $GOOD_LOGIN\\"" ]; then
  answer
else
  echo 'curl: (22) The requested URL returned error: 401' >&2; exit 22
fi
`;

const PASSWORD = 'a "test" value: \\ $x';
const tiles = JSON.parse(readFileSync('data/tiles.json', 'utf8')) as { file: string; bytes: number };
const FACTS_FILE = 'signs-0123456789ab.json';
const CHANGED = '2026-12-15T14:54:00Z';
const ago = (seconds: number) => JSON.stringify({
  checkedAt: new Date(Date.now() - seconds * 1000).toISOString(), changedAt: CHANGED, signsFile: FACTS_FILE,
});
const LIMITED = [{ id: 'M4/eastbound/J18-J17', limits: [{ mph: 50 }] }, { id: 'M6/southbound/J6-J5' }];
const issues = (secondsAgo: number, stretches: object[] = LIMITED) =>
  JSON.stringify({ generatedAt: new Date(Date.now() - secondsAgo * 1000).toISOString(), stretches });
const traffic = (secondsOlder: number) => JSON.stringify({ basedOn: new Date(Date.parse(CHANGED) - secondsOlder * 1000).toISOString() });

const before = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
const roadworks = (secondsAgo: number, heardAt: string | null = null) => JSON.stringify({ generatedAt: before(secondsAgo), heardAt, cells: {} });

const good = {
  STACK_STATUS: 'UPDATE_COMPLETE',
  PAYLOAD: '{"outcome":"changed","signCount":3890,"changed":50,"minutesSinceChange":0}',
  FUNCTION_ERROR: 'None',
  META: 'META',
  SCHEDULE: SCHEDULED,
  FAIL_FUNCTION: '',
  EXIT_FUNCTION: '',
  TILE_SIZE: String(tiles.bytes),
  NO_LOGIN: '401',
  OPEN_PATH: ' none',
  LATEST: ago(5),
  FACTS: JSON.stringify([{ id: 'M1/1234A', place: 'J10', lat: 51.9, lon: -0.4 }]),
  TRAFFIC: traffic(0),
  ISSUES: issues(60),
  CREATED: '2026-12-18T11:00:00.000000+00:00',
  DAYS_SIZE: '812',
  DAYS: JSON.stringify({ first: '2026-12-18T11:14:00.000Z', last: before(600), days: {} }),
  AREAS_WRITTEN: before(20).replace('.000Z', '+00:00'),
  AREAS: JSON.stringify({ generatedAt: before(20), areas: [] }),
  RECEIVER: 'https://receiver.example/',
  STREET_MANAGER: '405',
  UNSIGNED: '403',
  ROADWORKS: roadworks(20),
  ROADWORKS_SIZE: '900',
  SITE_DOMAIN: 'signs-staging.bromputers.co.uk',
  OPEN_SITE: '',
  GOOD_LOGIN: Buffer.from(`signs:${PASSWORD}`).toString('base64'),
  SITE_PASSWORD: PASSWORD,
};

async function smoke(args: string[], answers: Partial<typeof good> = {}, fakeNpx?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-'));
  const log = join(dir, 'calls.log');
  writeFileSync(log, '');
  writeFileSync(join(dir, 'aws'), FAKE_AWS);
  chmodSync(join(dir, 'aws'), 0o755);
  const curlLog = join(dir, 'curl.log');
  writeFileSync(curlLog, '');
  writeFileSync(join(dir, 'curl'), FAKE_CURL);
  chmodSync(join(dir, 'curl'), 0o755);
  // Nobody waits here.
  writeFileSync(join(dir, 'sleep'), '#!/usr/bin/env bash\n');
  chmodSync(join(dir, 'sleep'), 0o755);
  // The real tsx, without the half second that npx takes to find it, at every one of hundreds of starts.
  writeFileSync(join(dir, 'npx'), `#!/usr/bin/env bash\n${fakeNpx ?? `exec ${join(process.cwd(), 'node_modules/.bin/tsx')} "\${@:2}"`}\n`);
  chmodSync(join(dir, 'npx'), 0o755);
  const run = spawn('bash', ['scripts/smoke.sh', ...args], {
    env: { ...process.env, ...good, ...answers, AWS_LOG: log, CURL_LOG: curlLog, PATH: `${dir}:${process.env.PATH}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let [stdout, stderr] = ['', ''];
  run.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
  run.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  const [status] = await once(run, 'close') as [number | null];
  return { status, output: stdout + stderr, calls: readFileSync(log, 'utf8'), web: readFileSync(curlLog, 'utf8') };
}

test.concurrent('staging passes when a collection works', async () => {
  const { status, output, calls } = await smoke(['staging']);
  expect(output).toContain('3890 signs');
  expect(status).toBe(0);
  expect(calls).toContain('--function-name motorway-signs-staging-collector');
  expect(calls).toContain('--table-name motorway-signs-staging-state');
});

const invoked = (calls: string) => [...calls.matchAll(/--function-name (\S+)/g)].map(m => m[1]);

test.concurrent('staging runs every source once, then the checker, then the history jobs and the roadworks', async () => {
  const { status, calls } = await smoke(['staging']);
  expect(status).toBe(0);
  expect(invoked(calls)).toEqual([
    'motorway-signs-staging-collector',
    ...activeSources(staging).map(names('staging').source),
    'motorway-signs-staging-source-check',
    'motorway-signs-staging-history',
    'motorway-signs-staging-nightly',
    'motorway-signs-staging-roadworks-publish',
  ]);
  expect(invoked(calls)).toHaveLength(5 + SOURCE_NAMES.length);
});

const everySource = [
  ...activeSources(staging).map(names('staging').source), 'motorway-signs-staging-source-check', 'motorway-signs-staging-history', 'motorway-signs-staging-nightly',
  'motorway-signs-staging-roadworks-publish',
];

test.concurrent('staging names a failing source and still tries the others', async () => {
  const { status, output, calls } = await smoke(['staging'], { FAIL_FUNCTION: 'motorway-signs-staging-source-floods' });
  expect(status).toBe(1);
  expect(output).toMatch(/motorway-signs-staging-source-floods threw: .*boom/);
  expect(output).toMatch(/SMOKE TEST FAILED.*motorway-signs-staging-source-floods/);
  expect(invoked(calls).slice(1)).toEqual(everySource);
});

test.concurrent('staging counts a call that itself fails, names it and goes on', async () => {
  const { status, output, calls } = await smoke(['staging'], { EXIT_FUNCTION: 'motorway-signs-staging-source-tfl' });
  expect(status).toBe(1);
  expect(output).toMatch(/AccessDeniedException/);
  expect(output).toMatch(/SMOKE TEST FAILED.*motorway-signs-staging-source-tfl/);
  expect(invoked(calls).slice(1)).toEqual(everySource);
});

test.concurrent('staging fails when the config lists no active source', async () => {
  const { status, output, calls } = await smoke(['staging'], {}, `[[ "$*" == *activeSources* ]] && exit 0; exec ${join(process.cwd(), 'node_modules/.bin/tsx')} "\${@:2}"`);
  expect(status).toBe(1);
  expect(output).toMatch(/SMOKE TEST FAILED.*no sources/);
  expect(calls).not.toContain('source-check');
});

test.concurrent.each(['staging', 'production'])('%s fails with a message when the config cannot be read', async env => {
  const { status, output } = await smoke([env], {}, 'exit 1');
  expect(status).toBe(1);
  expect(output).toMatch(/SMOKE TEST FAILED/);
});

test.concurrent('staging fails when the checker throws', async () => {
  const { status, output } = await smoke(['staging'], { FAIL_FUNCTION: 'motorway-signs-staging-source-check' });
  expect(status).toBe(1);
  expect(output).toMatch(/source-check threw/);
});

test.concurrent.each([
  ['the collector throws', { FUNCTION_ERROR: 'Unhandled', PAYLOAD: '{"errorMessage":"no captures"}' }, /no captures/],
  ['there are too few signs', { PAYLOAD: '{"signCount":2999}' }, /2999/],
  ['the answer has no count', { PAYLOAD: '{}' }, /signs/],
  ['META is missing', { META: 'None' }, /META/],
  ['a stack is not complete', { STACK_STATUS: 'UPDATE_ROLLBACK_COMPLETE' }, /UPDATE_ROLLBACK_COMPLETE/],
])('staging fails when %s', async (_name, answers, message) => {
  const { status, output } = await smoke(['staging'], answers);
  expect(status).toBe(1);
  expect(output).toMatch(message);
});

/** Open to everyone, and its GitHub secret may be empty or gone. */
const PRODUCTION_SITE = { SITE_DOMAIN: 'signs.bromputers.co.uk', OPEN_SITE: '1', SITE_PASSWORD: '' };

test.concurrent('production checks the stacks, schedule and its site, and never starts a collection', async () => {
  const { status, output, calls, web } = await smoke(['production'], PRODUCTION_SITE);
  expect(output).toContain(`Schedule: ${SCHEDULED}, as configured`);
  expect(output).toContain('Site: live files');
  expect(status).toBe(0);
  expect(calls).not.toContain('lambda');
  expect(calls.match(/describe-stacks/g)).toHaveLength(5);
  expect(output).toMatch(/History: reaches \d+ seconds ago/);
  expect(web).not.toContain('areas.json');
  expect(calls).toContain('--bucket motorway-signs-production-site-');
  expect(web).toContain('https://signs.bromputers.co.uk/live/latest.json');
  expect(web).toContain(`https://signs.bromputers.co.uk/live/${FACTS_FILE}\n`);
});

test.concurrent('a password left over from before the launch is not sent to the open site', async () => {
  const { status, web } = await smoke(['production'], { ...PRODUCTION_SITE, SITE_PASSWORD: PASSWORD });
  expect(status).toBe(0);
  expect(web).not.toContain('--config');
});

test.concurrent('production fails when the schedule does not match the config', async () => {
  const { status, output } = await smoke(['production'], { ...PRODUCTION_SITE, SCHEDULE: UNSCHEDULED });
  expect(status).toBe(1);
  expect(output).toContain(`the schedule is ${UNSCHEDULED}, infra/config.ts says ${SCHEDULED}`);
});

test.concurrent('checks every stack that the config names', async () => {
  const checked = async (env: string) => {
    const { calls } = await smoke([env], env === 'production' ? PRODUCTION_SITE : {});
    return [...new Set([...calls.matchAll(/--stack-name (\S+)/g)].map(m => m[1]))]; // some are asked for their address too
  };
  expect(await checked('staging')).toEqual(stacksOf(staging));
  expect(await checked('production')).toEqual(stacksOf(production));
});

describe('the staging site', () => {
  test.concurrent('passes: tile file there, 401 without the password on page, live files and tiles, fresh with it', async () => {
    const { status, output, calls, web } = await smoke(['staging']);
    expect(output).toContain('Site: ');
    expect(output).toMatch(/traffic read 0 seconds behind the signs/);
    expect(output).toMatch(/issues written \d+ seconds ago/);
    expect(status).toBe(0);
    expect(calls).toContain('--bucket motorway-signs-staging-site-123456789012');
    expect(calls).toContain(`--prefix tiles/${tiles.file}`);
    for (const path of ['/', '/live/latest.json', `/tiles/${tiles.file}`]) expect(web).toContain(`https://signs-staging.bromputers.co.uk${path}\n`);
    expect(web).toContain(`--config - --output`);
    expect(web).toContain(`https://signs-staging.bromputers.co.uk/live/${FACTS_FILE}\n`);
  });

  test.concurrent('the password is in no command line, no environment of another program and no output', async () => {
    for (const answers of [{}, { GOOD_LOGIN: 'another' }]) {
      const { output, calls, web } = await smoke(['staging'], answers);
      // GOOD_LOGIN is how this test tells the stand-in what to expect.
      const seen = [output, calls, web.replace(/^GOOD_LOGIN=.*$/gm, '')].join('\n');
      expect(web).toContain('--config -');
      expect(seen).not.toContain(PASSWORD);
      expect(seen).not.toContain(good.GOOD_LOGIN);
    }
  });

  test.concurrent.each([
    ['the password is not given', { SITE_PASSWORD: '' }, /SITE_PASSWORD/],
    ['the tile file is missing', { TILE_SIZE: 'None' }, /upload-tiles/],
    ['the tile file has another size', { TILE_SIZE: '12' }, /12/],
    ['the page opens without a password', { NO_LOGIN: '200' }, /answered 200 without a password/],
    ['only the live files open without a password', { OPEN_PATH: '/live/latest.json' }, /latest.json answered 200 without/],
    ['the password is refused', { GOOD_LOGIN: 'another' }, /with the password/],
    ['the live file is old', { LATEST: ago(200) }, /2\d\d seconds/],
    ['the live file is not one', { LATEST: '<html>' }, /latest.json/],
    ['the live file has no time', { LATEST: '{}' }, /latest.json/],
    ['the live file names no facts file', { LATEST: JSON.stringify({ checkedAt: new Date().toISOString() }) }, /names no facts file/],
    ['the facts file is not a list', { FACTS: '<html>' }, new RegExp(`${FACTS_FILE} is not a list`)],
    ['the facts file is empty', { FACTS: '[]' }, new RegExp(`${FACTS_FILE} is not a list`)],
    ['the traffic file is more than 5 minutes behind the signs', { TRAFFIC: traffic(301) }, /traffic.json is 301 seconds behind/],
    ['the traffic file is not one', { TRAFFIC: '<html>' }, /traffic.json/],
    ['the traffic file says nothing it was read from', { TRAFFIC: '{}' }, /traffic.json/],
    ['the issues file is more than 20 minutes old', { ISSUES: issues(1201) }, /issues.json was written 1[2-9]\d\d seconds ago/],
    ['the issues file is not one', { ISSUES: '<html>' }, /issues.json/],
    ['the issues file says nothing of when', { ISSUES: '{}' }, /issues.json/],
  ])('fails when %s', async (_name, answers, message) => {
    const { status, output } = await smoke(['staging'], answers);
    expect(status).toBe(1);
    expect(output).toMatch(/SMOKE TEST FAILED/);
    expect(output).toMatch(message);
  });

  test.concurrent('an environment with no site needs no password and looks at no site', async () => {
    // Stands in for infra/config.ts giving production no site, as before 2026-12-18.
    const tsx = join(process.cwd(), 'node_modules/.bin/tsx');
    const npx = `[[ "$*" == *siteBucket* ]] && { echo; exit 0; }; exec ${tsx} "\${@:2}"`;
    const { status, calls, web } = await smoke(['production'], { SITE_PASSWORD: '' }, npx);
    expect(status).toBe(0);
    expect(calls).not.toContain('s3api');
    expect(web).toBe('');
  });
});

test.concurrent('staging says on how many stretches its speed limits are, and fails when they never come', async () => {
  const good = await smoke(['staging']);
  expect(good.output).toContain('Speed limits: on 1 stretches');
  expect(good.status).toBe(0);
  const none = await smoke(['staging'], { ISSUES: issues(60, []) });
  expect(none.status).toBe(1);
  expect(none.output).toMatch(/SMOKE TEST FAILED.*no speed limits.*seed-limits/);
});

test.concurrent('production only says how many: a night without them is possible', async () => {
  const { status, output } = await smoke(['production'], { ...PRODUCTION_SITE, ISSUES: issues(60, []) });
  expect(output).toContain('speed limits on 0 stretches');
  expect(status).toBe(0);
});

describe('the history', () => {
  test.concurrent('on staging both jobs run, the days reach to now and the ranking is new', async () => {
    const { status, output, web } = await smoke(['staging']);
    expect(output).toMatch(/History: reaches \d+ seconds ago, ranking made \d+ seconds ago/);
    expect(status).toBe(0);
    expect(web).toContain('https://signs-staging.bromputers.co.uk/history/days.json\n');
  });

  test.concurrent.each([
    ['the history job throws', { FAIL_FUNCTION: 'motorway-signs-staging-history' }, /motorway-signs-staging-history threw: .*boom/],
    ['the nightly job throws', { FAIL_FUNCTION: 'motorway-signs-staging-nightly' }, /motorway-signs-staging-nightly threw: .*boom/],
    ['the days stop half an hour ago', { DAYS: JSON.stringify({ last: before(2_000) }) }, /history\/days.json reaches only \d+ seconds ago/],
    ['the days say nothing', { DAYS: '{}' }, /days.json/],
    ['the ranking is an old one', { AREAS_WRITTEN: before(4_000) }, /areas.json was written \d+ seconds ago/],
    ['there is no ranking', { AREAS_WRITTEN: 'None' }, /areas.json is not there/],
    ['the ranking is no list', { AREAS: '{}' }, /areas.json is not a list/],
  ])('staging fails when %s', async (_name, answers, message) => {
    const { status, output } = await smoke(['staging'], answers);
    expect(status).toBe(1);
    expect(output).toMatch(message);
  });

  test.concurrent('a new stack in production has a first run to wait for; an old one without days fails', async () => {
    const fresh = await smoke(['production'], { ...PRODUCTION_SITE, DAYS_SIZE: 'None', CREATED: before(300) });
    expect(fresh.output).toContain('History: nothing yet');
    expect(fresh.status).toBe(0);
    const old = await smoke(['production'], { ...PRODUCTION_SITE, DAYS_SIZE: 'None' });
    expect(old.output).toMatch(/days.json is not there/);
    expect(old.status).toBe(1);
  });
});

test.concurrent('anything else is refused', async () => {
  for (const args of [[], ['prod']]) {
    const { status, calls } = await smoke(args);
    expect(status).toBe(2);
    expect(calls).toBe('');
  }
});

describe('the roadworks', () => {
  test.concurrent('on staging the publisher runs, the files are new, and the open address refuses what nobody signed', async () => {
    const { status, output, calls, web } = await smoke(['staging']);
    expect(output).toMatch(/Roadworks: made \d+ seconds ago, last heard from Street Manager: never/);
    expect(status).toBe(0);
    expect(calls).toContain('--function-name motorway-signs-staging-roadworks-publish');
    expect(web).toContain('--data {} https://receiver.example/\n');
  });

  test.concurrent.each([
    ['the publisher throws', { FAIL_FUNCTION: 'motorway-signs-staging-roadworks-publish' }, /roadworks-publish threw: .*boom/],
    ['the receiver takes what nobody signed', { UNSIGNED: '200' }, /answered 200 to a message that nobody signed/],
    ['the address of Street Manager leads elsewhere', { STREET_MANAGER: '401' }, /\/street-manager answered 401, not the 405/],
    ['the files are old', { ROADWORKS: roadworks(2_800) }, /roadworks\/index.json was made \d+ seconds ago/],
    ['the index is not one', { ROADWORKS: '<html>' }, /roadworks\/index.json says no time/],
  ])('fails when %s', async (_name, answers, message) => {
    const { status, output } = await smoke(['staging'], answers);
    expect(status).toBe(1);
    expect(output).toMatch(message);
  });

  test.concurrent('a new stack in production has its first files to wait for; an old one without them fails', async () => {
    // Stands in for infra/config.ts giving production its roadworks: the last two words of the line about the site.
    const npx = `${join(process.cwd(), 'node_modules/.bin/tsx')} "\${@:2}" | { [[ "$*" == *siteBucket* ]] && sed 's/ [a-z]* [a-z]*$/ true true/' || cat; }`;
    const fresh = await smoke(['production'], { ...PRODUCTION_SITE, ROADWORKS_SIZE: 'None', CREATED: before(300) }, npx);
    expect(fresh.output).toContain('Roadworks: nothing yet');
    expect(fresh.status).toBe(0);
    const old = await smoke(['production'], { ...PRODUCTION_SITE, ROADWORKS_SIZE: 'None' }, npx);
    expect(old.output).toMatch(/roadworks\/index.json is not there/);
    expect(old.status).toBe(1);
  });
});
