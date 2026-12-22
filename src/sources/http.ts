import { askWithRetries, jsonOrText, retryDelays, wait } from './request.ts';
import type { SnapshotSource } from './source.ts';

const CALL_TIMEOUT_MS = 10_000;
const RETRIES = 2;

/** One public page. With `as: 'json'`, a 200 that is not JSON is returned as its text. */
export function httpSource(o: {
  url: string;
  as: 'json' | 'text';
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}): SnapshotSource {
  const doFetch = o.fetch ?? fetch;

  return {
    async fetchPages() {
      const { body } = await askWithRetries({
        who: new URL(o.url).host,
        delays: retryDelays(RETRIES),
        sleep: o.sleep ?? wait,
        call: async () => {
          const response = await doFetch(o.url, {
            headers: { 'User-Agent': 'motorway-signs-collector' },
            signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
          });
          return { status: response.status, body: response.status === 200 ? await response.text() : '' };
        },
      });
      return [o.as === 'json' ? jsonOrText(body) : body];
    },
  };
}
