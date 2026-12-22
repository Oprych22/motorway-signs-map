import { expect, test, vi } from 'vitest';
import { httpSource } from '../../src/sources/http.ts';

const URL_ = 'https://example.test/data';

function setup(as: 'json' | 'text', ...replies: ({ status?: number; body?: string } | Error)[]) {
  let call = 0;
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit): Promise<Response> => {
    const r = replies[Math.min(call++, replies.length - 1)]!;
    if (r instanceof Error) throw r;
    return new Response(r.body ?? '{}', { status: r.status ?? 200 });
  });
  const sleep = vi.fn(async (_ms: number) => {});
  return { fetch, sleep, source: httpSource({ url: URL_, as, fetch, sleep }) };
}

test('gives one page of parsed json', async () => {
  const { fetch, source } = setup('json', { body: '{"a":1}' });
  expect(await source.fetchPages()).toEqual([{ a: 1 }]);
  expect(fetch.mock.calls[0]![0]).toBe(URL_);
});

test('gives text as it is', async () => {
  const { source } = setup('text', { body: '<rss/>' });
  expect(await source.fetchPages()).toEqual(['<rss/>']);
});

test('a 200 that is not json comes back as its text', async () => {
  const { source } = setup('json', { body: '<html>Oops</html>' });
  expect(await source.fetchPages()).toEqual(['<html>Oops</html>']);
});

test('sends a generic user agent and a timeout signal', async () => {
  const { fetch, source } = setup('json', {});
  await source.fetchPages();
  const init = fetch.mock.calls[0]![1]!;
  expect(init.headers).toEqual({ 'User-Agent': 'motorway-signs-collector' });
  expect(init.signal).toBeInstanceOf(AbortSignal);
});

test('retries a network error, 429 and 5xx after 1 s then 3 s', async () => {
  const { fetch, sleep, source } = setup('json', new TypeError('fetch failed'), { status: 429 }, { body: '{"ok":true}' });
  expect(await source.fetchPages()).toEqual([{ ok: true }]);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(sleep.mock.calls.map(c => c[0])).toEqual([1_000, 3_000]);
});

test('gives up after the two retries', async () => {
  const { fetch, source } = setup('json', { status: 503 });
  await expect(source.fetchPages()).rejects.toThrow('answered 503');
  expect(fetch).toHaveBeenCalledTimes(3);
});

test('does not retry a 404', async () => {
  const { fetch, sleep, source } = setup('json', { status: 404 });
  await expect(source.fetchPages()).rejects.toThrow('answered 404');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(sleep).not.toHaveBeenCalled();
});
