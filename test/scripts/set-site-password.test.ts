import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { withoutProductionSite } from './without-site.ts';

const ARN = 'arn:aws:cloudfront::123456789012:key-value-store/abc';

/** Stands in for the AWS command line: logs each call with its stdin, and answers the way the real one prints. */
const FAKE_AWS = `#!/usr/bin/env bash
echo "ARGS $*" >> "$AWS_LOG"
case "$1 $2" in
  'cloudformation describe-stacks') echo "$STORE_ARN" ;;
  'cloudfront-keyvaluestore describe-key-value-store') echo ETAG1 ;;
  'cloudfront-keyvaluestore put-key')
    # As the real one: reads the file it is given, twice, so a pipe would come out empty.
    while [ $# -gt 0 ]; do [ "$1" = --cli-input-json ] && input=\${2#file://}; shift; done
    cat "$input" > /dev/null
    echo "STDIN $(cat "$input")" >> "$AWS_LOG"
    echo "FILE $input $(stat -c %a "$input") $(stat -c %a "$(dirname "$input")")" >> "$AWS_LOG"
    [ -z "$FAIL_PUT" ] || exit 254; echo ETAG2 ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
`;
const FAKE_GH = `#!/usr/bin/env bash
echo "ARGS $*" >> "$GH_LOG"
echo "STDIN $(cat)" >> "$GH_LOG"
`;

const PASSWORD = 'a long "test" value \\ $x and more';

function run(args: string[], input: string, env: Record<string, string> = {}, script = 'scripts/set-site-password.sh') {
  const dir = mkdtempSync(join(tmpdir(), 'password-'));
  const awsLog = join(dir, 'aws.log');
  const ghLog = join(dir, 'gh.log');
  for (const [name, text] of [['aws', FAKE_AWS], ['gh', FAKE_GH]] as const) {
    writeFileSync(join(dir, name), text);
    chmodSync(join(dir, name), 0o755);
  }
  writeFileSync(awsLog, '');
  writeFileSync(ghLog, '');
  const result = spawnSync('bash', [script, ...args], {
    input,
    encoding: 'utf8',
    env: { ...process.env, STORE_ARN: ARN, FAIL_PUT: '', ...env, AWS_LOG: awsLog, GH_LOG: ghLog, PATH: `${dir}:${process.env.PATH}` },
  });
  return { status: result.status, output: result.stdout + result.stderr, aws: readFileSync(awsLog, 'utf8'), gh: readFileSync(ghLog, 'utf8') };
}

const twice = (password: string) => `${password}\n${password}\n`;
const args = (log: string) => log.split('\n').filter(line => line.startsWith('ARGS ')).join('\n');

test('puts the whole header in the store and the password alone in GitHub, each on stdin', () => {
  const { status, output, aws, gh } = run(['staging'], twice(PASSWORD));
  expect(output).toContain('STAGING_SITE_PASSWORD');
  expect(status).toBe(0);
  expect(aws).toContain('--stack-name motorway-signs-staging-site');
  const put = JSON.parse(/^STDIN (.*)$/m.exec(aws)![1]!) as Record<string, string>;
  expect(put).toEqual({
    KvsARN: ARN,
    Key: 'auth',
    Value: `Basic ${Buffer.from(`signs:${PASSWORD}`).toString('base64')}`,
    IfMatch: 'ETAG1',
  });
  expect(gh).toBe(`ARGS secret set STAGING_SITE_PASSWORD\nSTDIN ${PASSWORD}\n`);
});

test('the file that carries the header to the store is only for this user, and gone afterwards', () => {
  for (const env of [{}, { FAIL_PUT: '1' }] as Record<string, string>[]) {
    const { aws } = run(['staging'], twice(PASSWORD), env);
    const [, file, mode, folderMode] = /^FILE (\S+) (\d+) (\d+)$/m.exec(aws)!;
    expect([mode, folderMode]).toEqual(['600', '700']);
    expect(existsSync(dirname(file!))).toBe(false);
  }
});

test('the password and the header are on no command line and in no output', () => {
  const { output, aws, gh } = run(['staging'], twice(PASSWORD));
  const header = Buffer.from(`signs:${PASSWORD}`).toString('base64');
  for (const seen of [output, args(aws), args(gh)]) {
    expect(seen).not.toContain(PASSWORD);
    expect(seen).not.toContain(header);
  }
});

test.each([
  ['the two differ', `${PASSWORD}\nsomething else entirely here\n`, /not the same/],
  ['it is short', twice('short'), /Shorter than 20/],
  ['it has a colon', twice('a:long:enough:password:here'), /colon/],
])('changes nothing when %s', (_name, input, message) => {
  const { status, output, aws, gh } = run(['staging'], input);
  expect(status).toBe(1);
  expect(output).toMatch(message);
  expect(aws).not.toContain('put-key');
  expect(gh).toBe('');
});

test('changes nothing when the site stack is not deployed', () => {
  const { status, output, aws, gh } = run(['staging'], twice(PASSWORD), { STORE_ARN: 'None' });
  expect(status).toBe(1);
  expect(output).toMatch(/deploy the site stack first/);
  expect(aws).not.toContain('put-key');
  expect(gh).toBe('');
});

test('a store that refuses the change leaves GitHub as it was', () => {
  const { status, gh } = run(['staging'], twice(PASSWORD), { FAIL_PUT: '1' });
  expect(status).not.toBe(0);
  expect(gh).toBe('');
});

test('refuses production, which is open to everyone', () => {
  const { status, output, aws, gh } = run(['production'], twice(PASSWORD));
  expect(status).toBe(1);
  expect(output).toMatch(/production has no site with a password/);
  expect([aws, gh]).toEqual(['', '']);
});

test('refuses an environment with no site, and anything else', () => {
  // A copy of the project whose infra/config.ts gives production no website.
  const dir = mkdtempSync(join(tmpdir(), 'password-project-'));
  mkdirSync(join(dir, 'scripts'));
  copyFileSync('scripts/set-site-password.sh', join(dir, 'scripts', 'set-site-password.sh'));
  for (const link of ['src', 'node_modules', 'package.json']) symlinkSync(resolve(link), join(dir, link));
  withoutProductionSite(dir);
  const production = run(['production'], twice(PASSWORD), {}, join(dir, 'scripts', 'set-site-password.sh'));
  expect(production.status).toBe(1);
  expect(production.output).toMatch(/production has no site with a password/);
  expect(production.aws).toBe('');
  expect(production.gh).toBe('');
  for (const bad of [[], ['prod']]) expect(run(bad, '').status).toBe(2);
});
