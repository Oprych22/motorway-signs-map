import { describe, expect, test, vi } from 'vitest';
import { nhPages, nhSource } from '../../src/sources/nh.ts';

const START = 'https://api.data.nationalhighways.co.uk/dvms/v1.0/vms';
const KEY = 'not-a-real-key';

type Reply = { status?: number; body?: unknown; next?: string; headers?: Record<string, string> } | Error;

/** Answers each call with the next reply; the last one repeats. */
function fakeFetch(...replies: Reply[]) {
  let call = 0;
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit): Promise<Response> => {
    const reply = replies[Math.min(call++, replies.length - 1)]!;
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body ?? {}), {
      status: reply.status ?? 200,
      headers: { ...reply.headers, ...(reply.next ? { 'x-next': reply.next } : {}) },
    });
  });
}

function setup(...replies: Reply[]) {
  const fetch = fakeFetch(...replies);
  const sleep = vi.fn(async (_ms: number) => {});
  const source = nhSource({ getKey: async () => KEY, fetch, sleep });
  return { fetch, sleep, source };
}

const page = (n: number) => ({ D2Payload: { n } });

test('follows x-next until it is absent', async () => {
  const { fetch, source } = setup(
    { body: page(1), next: `${START}?PageCursor=2` },
    { body: page(2), next: `${START}?PageCursor=3` },
    { body: page(3) });
  expect(await source.fetchPages()).toEqual([page(1), page(2), page(3)]);
  expect(fetch.mock.calls.map(c => c[0])).toEqual([START, `${START}?PageCursor=2`, `${START}?PageCursor=3`]);
});

test('sends the key and media type headers on every page', async () => {
  const { fetch, source } = setup({ next: `${START}?PageCursor=2` }, {});
  await source.fetchPages();
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const [, init] of fetch.mock.calls) {
    const headers = new Headers(init!.headers);
    expect(headers.get('Ocp-Apim-Subscription-Key')).toBe(KEY);
    expect(headers.get('X-Response-MediaType')).toBe('application/json');
  }
});

describe('the key only goes to National Highways', () => {
  test.each([
    ['another host', 'https://evil.example/dvms/v1.0/vms'],
    ['plain http', START.replace('https', 'http')],
    ['another port', START.replace('.uk/', '.uk:8443/')],
  ])('refuses x-next on %s', async (_name, next) => {
    const { fetch, source } = setup({ next });
    await expect(source.fetchPages()).rejects.toThrow(/unexpected host/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('does not follow redirects, which would carry the key along', async () => {
    const { fetch, source } = setup({ status: 302, headers: { location: 'https://evil.example/' } });
    await expect(source.fetchPages()).rejects.toThrow(/302/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![1]!.redirect).toBe('manual');
  });
});

test('stops after 8 pages', async () => {
  const { fetch, source } = setup({ next: START });
  await expect(source.fetchPages()).rejects.toThrow(/too many pages/);
  expect(fetch).toHaveBeenCalledTimes(8);
});

describe('retries 429, 5xx and network errors twice per snapshot in total', () => {
  test.each([
    ['503', { status: 503 }],
    ['429', { status: 429 }],
    ['a network error', new TypeError('fetch failed')],
  ])('%s then 200 succeeds', async (_name, failure) => {
    const { sleep, source } = setup(failure, { body: page(1) });
    expect(await source.fetchPages()).toEqual([page(1)]);
    expect(sleep.mock.calls).toEqual([[1000]]);
  });

  test('three 503s reject', async () => {
    const { fetch, sleep, source } = setup({ status: 503 });
    await expect(source.fetchPages()).rejects.toThrow(/503/);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[1000], [3000]]);
  });

  test('the two retries are shared by all pages', async () => {
    const { fetch, source } = setup(
      { status: 503 }, { next: `${START}?PageCursor=2` },
      { status: 503 }, { next: `${START}?PageCursor=3` },
      { status: 503 }, {});
    await expect(source.fetchPages()).rejects.toThrow(/503/);
    expect(fetch).toHaveBeenCalledTimes(5);
  });
});

test('does not retry 401', async () => {
  const { fetch, source } = setup({ status: 401, body: { message: `bad key ${KEY}` } });
  const error = await source.fetchPages().catch((e: unknown) => e);
  expect(String(error)).toMatch(/401/);
  expect(String(error)).not.toContain(KEY);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('a key that cannot be a header is never repeated in the error', async () => {
  // The real fetch quotes the bad header value in its error message. It fails before any network call.
  const bad = 'first-half\nsecond-half';
  const source = nhSource({ getKey: async () => bad, sleep: async () => {} });
  const error = await source.fetchPages().catch((e: unknown) => e) as Error;
  expect(error).toBeInstanceOf(Error);
  expect(`${String(error)} ${error.stack} ${String(error.cause)}`).not.toMatch(/first-half|second-half/);
});

test('every call has a time limit', async () => {
  const { fetch, source } = setup({});
  await source.fetchPages();
  expect(fetch.mock.calls[0]![1]!.signal).toBeInstanceOf(AbortSignal);
});

describe('nhPages', () => {
  const CLOSURES = 'https://api.data.nationalhighways.co.uk/roads/v2.0/closures?closureType=planned';
  function closures(...replies: Reply[]) {
    const fetch = fakeFetch(...replies);
    const sleep = vi.fn(async (_ms: number) => {});
    const source = nhPages({ start: CLOSURES, maxPages: 4, retries: 0, getKey: async () => KEY, fetch, sleep });
    return { fetch, sleep, source };
  }

  test('starts where it is told and follows x-next', async () => {
    const { fetch, source } = closures({ body: page(1), next: `${CLOSURES}&PageCursor=2` }, { body: page(2) });
    expect(await source.fetchPages()).toEqual([page(1), page(2)]);
    expect(fetch.mock.calls.map(c => c[0])).toEqual([CLOSURES, `${CLOSURES}&PageCursor=2`]);
  });

  test.each<[string, Reply, RegExp]>([
    ['a 503', { status: 503 }, /503/],
    ['a network error', new TypeError('fetch failed'), /could not be reached \(TypeError\)/],
  ])('without retries, %s rejects after one call', async (_name, reply, message) => {
    const { fetch, sleep, source } = closures(reply);
    await expect(source.fetchPages()).rejects.toThrow(message);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test('stops at its own page limit', async () => {
    const { fetch, source } = closures({ next: CLOSURES });
    await expect(source.fetchPages()).rejects.toThrow(/too many pages \(over 4\)/);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  test('a 200 that is not json comes back as its text, so it can be kept', async () => {
    const source = nhPages({
      start: CLOSURES, maxPages: 4, retries: 0, getKey: async () => KEY,
      fetch: async () => new Response('<html>Oops</html>'),
    });
    expect(await source.fetchPages()).toEqual(['<html>Oops</html>']);
  });

  test('refuses to start anywhere but National Highways', async () => {
    const fetch = fakeFetch({});
    const source = nhPages({ start: 'https://evil.example/', maxPages: 4, retries: 0, getKey: async () => KEY, fetch });
    await expect(source.fetchPages()).rejects.toThrow(/unexpected host/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
