import { wait } from './request.ts';
import type { SnapshotSource } from './source.ts';

/*
 * The National Highways key allows 10 calls in a minute for all feeds together. The signs come first: 5 calls every
 * minute, up to 2 more as retries, and they never wait. Closures and speed limits share 3 in any 60 seconds, not only
 * in those of the clock: they keep the times of their last calls where each can read them, and wait for room.
 * EventBridge Scheduler starts a schedule at any second of its minute (the signs' is at :12), so fixed moments would
 * need a Lambda that waits most of a minute, paid for. test/sources/budget.test.ts plays the schedules.
 */
export const OTHER_CALLS = 3;
/** A little over a minute: calls can take longer to arrive than the one before. */
const WINDOW_MS = 62_000;
const CALL_TIMEOUT_MS = 8_000;
/**
 * No call of a run starts later than this after the run did, however many it makes. With the last call's timeout that
 * leaves 12 of the Lambda's 50 seconds to keep the answer. The next run tries again.
 */
export const LAST_CALL_MS = 30_000;

/** The calls of several Lambdas. */
export interface CallLog {
  read(): Promise<{ calls: number[]; version: number }>;
  /** False when another wrote since `version` was read. */
  write(calls: number[], version: number): Promise<boolean>;
}

interface Clock { now?: () => number; sleep?: (ms: number) => Promise<void>; fetch?: typeof fetch }

/** Comes back when there is room for a call, which then counts as made; throws when there is none before `deadline`. */
async function takeTurn(log: CallLog, deadline: number, now: () => number, sleep: (ms: number) => Promise<void>): Promise<void> {
  for (;;) {
    const { calls, version } = await log.read();
    const at = now();
    const recent = calls.filter(call => at - call < WINDOW_MS); // oldest first
    const waitMs = recent.length < OTHER_CALLS ? 0 : recent[recent.length - OTHER_CALLS]! + WINDOW_MS - at;
    if (at + waitMs > deadline) throw new Error('No room for another call to National Highways in this run');
    if (waitMs > 0) await sleep(waitMs);
    else if (await log.write([...recent, at], version)) return;
  }
}

/** A source of National Highways whose every call, made through the `fetch` it is given, waits for its turn. */
export function takingTurns(log: CallLog, make: (counted: typeof fetch) => SnapshotSource, o: Clock = {}): SnapshotSource {
  const { now = Date.now, sleep = wait } = o;
  return {
    async fetchPages() {
      const deadline = now() + LAST_CALL_MS;
      let noTurn: unknown;
      const counted: typeof fetch = async (url, init) => {
        try {
          await takeTurn(log, deadline, now, sleep);
        } catch (e) {
          noTurn = e;
          throw e;
        }
        // The one it comes with has run while waiting.
        return (o.fetch ?? fetch)(url, { ...init, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
      };
      try {
        return await make(counted).fetchPages();
      } catch (e) {
        // Or it would be told as National Highways not being reached.
        throw noTurn ?? e;
      }
    },
  };
}
