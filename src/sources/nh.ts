import { askWithRetries, jsonOrText, retryDelays, wait } from './request.ts';
import type { SnapshotSource } from './source.ts';

const ORIGIN = 'https://api.data.nationalhighways.co.uk';
const CALL_TIMEOUT_MS = 8_000;

interface Access {
  getKey: () => Promise<string>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

interface Reply { status: number; next: string | null; body: string }

/**
 * Every page of one National Highways feed, following x-next. The key allows 10 calls a minute for
 * all feeds together, so each feed states its worst case: `maxPages` pages, and `retries` further
 * calls shared by the whole snapshot. A `start` that depends on the time is a function, asked at each snapshot.
 */
export function nhPages(o: Access & { start: string | (() => string); maxPages: number; retries: number }): SnapshotSource {
  const doFetch = o.fetch ?? fetch;

  async function call(url: string, key: string): Promise<Reply> {
    const response = await doFetch(url, {
      headers: { 'Ocp-Apim-Subscription-Key': key, 'X-Response-MediaType': 'application/json' },
      // Following a redirect would hand the key to wherever it points.
      redirect: 'manual',
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    return { status: response.status, next: response.headers.get('x-next'), body: await response.text() };
  }

  return {
    async fetchPages() {
      let url: string | null = onlyNationalHighways('The start address', typeof o.start === 'string' ? o.start : o.start());
      const key = await o.getKey();
      const delays = retryDelays(o.retries);
      const pages: unknown[] = [];
      while (url !== null) {
        if (pages.length === o.maxPages) {
          throw new Error(`National Highways sent too many pages (over ${o.maxPages})`);
        }
        const here: string = url;
        const reply: Reply = await askWithRetries({
          who: 'National Highways', call: () => call(here, key), delays, sleep: o.sleep ?? wait,
        });
        pages.push(jsonOrText(reply.body));
        url = reply.next === null ? null : onlyNationalHighways('x-next', reply.next, here);
      }
      return pages;
    },
  };
}

/** Every sign. A snapshot is 5 pages today; more than 8 means the paging is looping. */
export function nhSource(o: Access): SnapshotSource {
  return nhPages({ ...o, start: `${ORIGIN}/dvms/v1.0/vms`, maxPages: 8, retries: 2 });
}

/** The key is sent to every address we call, so none may be on another host. */
function onlyNationalHighways(what: string, address: string, base?: string): string {
  const url = new URL(address, base);
  if (url.origin !== ORIGIN) throw new Error(`${what} points at an unexpected host: ${url.origin}`);
  return url.href;
}
