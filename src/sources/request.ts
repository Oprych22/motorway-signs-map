/** Real waiting; tests pass their own. */
export const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/** 1 s, then 3 s, then 9 s and so on. */
export const retryDelays = (retries: number): number[] => Array.from({ length: retries }, (_, i) => 1_000 * 3 ** i);

/**
 * Asks until the answer is a 200. Network errors, 429 and 5xx are tried again after each of `delays`;
 * any other status is final. A delay is taken off the list when used, so calls that share a list
 * share its retries.
 */
export async function askWithRetries<R extends { status: number }>(o: {
  /** Named in the errors. */
  who: string;
  call: () => Promise<R>;
  delays: number[];
  sleep: (ms: number) => Promise<void>;
}): Promise<R> {
  for (;;) {
    let problem: string;
    try {
      const reply = await o.call();
      if (reply.status === 200) return reply;
      problem = `${o.who} answered ${reply.status}`;
      if (reply.status !== 429 && reply.status < 500) throw new Refused(problem);
    } catch (e) {
      if (e instanceof Refused) throw e;
      // Name only, and no `cause`: fetch can quote header values, so the key, in its message.
      problem = `${o.who} could not be reached (${e instanceof Error ? e.name : 'unknown error'})`;
    }
    const delay = o.delays.shift();
    if (delay === undefined) throw new Error(problem);
    await o.sleep(delay);
  }
}

/**
 * A 200 that is not JSON (an HTML error page) is given as its text, so that the caller can keep it
 * raw and the parser can refuse it.
 */
export function jsonOrText(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

/** An answer that asking again will not change, such as 401 or 404. */
class Refused extends Error {}
