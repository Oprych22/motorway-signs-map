import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, test } from 'vitest';

const file = readFileSync(new URL('../../infra/password.js', import.meta.url), 'utf8');
const IMPORT = "import cf from 'cloudfront';\n";

/** Runs the file that is deployed. Only its import is replaced, as Node has no 'cloudfront' module. */
function handlerWith(get: (key: string) => Promise<unknown>): (event: unknown) => Promise<any> {
  const context: { handler?: (event: unknown) => Promise<any> } = {};
  runInNewContext(`${file.replace(IMPORT, '')}\nthis.handler = handler;`, Object.assign(context, { cf: { kvs: () => ({ get }) } }));
  return context.handler!;
}

const storeOf = (values: Record<string, unknown>) => async (key: string) => {
  // The real one throws for a key it does not have.
  if (!(key in values)) throw new Error('KeyNotFound');
  return values[key];
};

const header = (login: string) => `Basic ${Buffer.from(login).toString('base64')}`;
const GOOD = header('someone:a test value');
const requestWith = (authorization?: string) => ({
  method: 'GET', uri: '/live/latest.json', querystring: {}, cookies: {},
  headers: { host: { value: 'example.com' }, ...(authorization === undefined ? {} : { authorization: { value: authorization } }) },
});

function expectRefused(answer: any) {
  expect(answer.statusCode).toBe(401);
  expect(answer.headers['www-authenticate'].value).toMatch(/^Basic realm="/);
  expect(answer.headers['cache-control'].value).toBe('no-store');
  expect(answer.headers['x-robots-tag'].value).toBe('noindex');
  expect(answer.uri).toBeUndefined();
}

test('is the CloudFront module it says it is, and small enough for CloudFront', () => {
  expect(file.split(IMPORT)).toHaveLength(2);
  expect(Buffer.byteLength(file)).toBeLessThan(10_000);
});

test('the right header passes the request on unchanged', async () => {
  const request = requestWith(GOOD);
  expect(await handlerWith(storeOf({ auth: GOOD }))({ request })).toBe(request);
});

describe('answers 401 and asks for a password', () => {
  test.each([
    ['a wrong password', header('someone:wrong')],
    ['no header', undefined],
    ['an empty header', ''],
    ['the right value with something after it', `${GOOD}x`],
    ['the right value without its scheme', GOOD.slice('Basic '.length)],
  ])('for %s', async (_name, given) => {
    expectRefused(await handlerWith(storeOf({ auth: GOOD }))({ request: requestWith(given) }));
  });

  test.each([undefined, '', 'undefined', 'null', GOOD])('when nothing is stored and the header is %s', async given => {
    expectRefused(await handlerWith(storeOf({}))({ request: requestWith(given) }));
  });

  test.each([['', ''], [undefined, undefined], ['Basic ', 'Basic '], ['a plain password', 'a plain password']])(
    'when the store holds %j, which is no login, and the header is the same', async (stored, given) => {
      expectRefused(await handlerWith(storeOf({ auth: stored }))({ request: requestWith(given) }));
    });

  test('when the store cannot be read', async () => {
    const broken = handlerWith(async () => { throw new Error('store is down'); });
    expectRefused(await broken({ request: requestWith(GOOD) }));
  });
});
