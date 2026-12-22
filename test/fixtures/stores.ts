import type { LivePublisher, RawStore, StateMeta, StateStore } from '../../src/collect.ts';
import type { Sign } from '../../src/signs/types.ts';

/** In-memory stores that remember the order of writes. */
export function memoryStores() {
  const log: string[] = [];
  const signs = new Map<string, Sign>();
  let meta: StateMeta | null = null;
  const checks = { failing: false };
  const raw: RawStore = {
    async save(at) { log.push('save'); return `raw/${at.toISOString()}`; },
    async checked(at) {
      if (checks.failing) throw new Error('no check written');
      log.push(`checked ${at.toISOString()}`);
    },
    async saveRejected(at) { log.push('saveRejected'); return `rejected/${at.toISOString()}`; },
  };
  const state: StateStore = {
    async readMeta() { return meta; },
    async readAll() { log.push('readAll'); return new Map(signs); },
    async apply(c) {
      log.push(`apply +${c.put.length} -${c.removed.length}`);
      for (const s of c.put) signs.set(s.id, s);
      for (const id of c.removed) signs.delete(id);
    },
    async writeMeta(m) { log.push('writeMeta'); meta = m; },
  };
  const published: { signs: Sign[]; checkedAt: string; changedAt: string }[] = [];
  const live = { failing: false };
  const publisher: LivePublisher = {
    async publish(s, at) {
      if (live.failing) throw new Error('publish failed');
      log.push('publish');
      published.push({ signs: s, ...at });
    },
  };
  return { log, signs, raw, state, meta: () => meta, publisher, published, live, checks };
}
