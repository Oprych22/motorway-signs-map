import { describe, expect, test } from 'vitest';
import { packHour, pictureAt } from '../../src/history/replay.ts';
import type { Picture } from '../../src/history/types.ts';
import { liveFiles, type LatestFile } from '../../src/live/files.ts';
import { parsePages } from '../../src/signs/parse.ts';
import { readTraffic } from '../../src/traffic/read.ts';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';
import type { IssuesFile } from '../../src/issues/types.ts';
import { loadFixture } from '../fixtures/load.ts';

const time = (minute: number) => `2026-12-18T17:${String(minute).padStart(2, '0')}:14.000Z`;
const says = (id: string, words: string, setAt = time(0)): LatestFile['lit'][number] => ({ id, type: 'x', lines: [words], setAt });
const picture = (minute: number, lit: LatestFile['lit'], stretches: string[] = [], more: Partial<Picture> = {}): Picture => ({
  at: time(minute), signsFile: 'signs-a.json', lit, issues: null,
  traffic: {
    basedOn: time(minute), readAt: time(minute), holdUps: [], unread: 0, unplaced: lit.length,
    stretches: stretches.map(id => ({ id, trouble: 'queue', fromKm: 0, here: lit.map(s => s.id), named: [], since: time(0), other: [] })),
  },
  ...more,
});
const pack = (pictures: Picture[]) =>
  JSON.parse(JSON.stringify(packHour({ hour: '2026-12-18T17:00:00.000Z', rules: 'r', recorded: false, pictures, known: [[time(0), time(59)]] }))) as ReturnType<typeof packHour>;
const everyOne = (pictures: Picture[]) => {
  const hour = pack(pictures);
  for (const p of pictures) expect(pictureAt(hour, p.at)).toEqual(p);
  return hour;
};

describe('an hour file gives back every picture', () => {
  test('signs that change, go dark and come back; stretches that clear', () => {
    everyOne([
      picture(1, [says('a', 'QUEUE'), says('c', 'FOG')], ['M1/x', 'M6/x']),
      picture(6, [says('b', 'SLOW'), says('c', 'FOG')], ['M6/x']),
      picture(11, [says('a', 'QUEUE'), says('b', 'SLOW'), says('c', 'ICE')], ['M1/x', 'M6/x']),
      picture(16, [], []),
    ]);
  });

  test('only the set time of a message changes', () => {
    everyOne([picture(1, [says('a', 'QUEUE')]), picture(6, [says('a', 'QUEUE', time(5))])]);
  });

  test('the facts file and the issues change, and the issues go away', () => {
    const issues = { generatedAt: time(5), stretches: [], floods: [] } as unknown as IssuesFile;
    everyOne([
      picture(1, [says('a', 'QUEUE')]), picture(6, [says('a', 'QUEUE')], [], { signsFile: 'signs-b.json', issues }),
      picture(11, [says('a', 'QUEUE')], [], { signsFile: 'signs-b.json', issues: null }),
    ]);
  });

  test('a real capture, then with some signs changed', () => {
    const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
    const signs = parsePages(loadFixture());
    const real = (minute: number, dark: number): Picture => {
      const said = signs.map((s, i) => (i % 7 < dark ? { ...s, lines: [] } : s));
      const { latest, facts } = liveFiles(said, { checkedAt: time(minute), changedAt: time(minute), recorded: false });
      return { at: time(minute), signsFile: latest.signsFile, lit: latest.lit, traffic: readTraffic(latest, facts, roads, new Date(time(minute))), issues: null };
    };
    const pictures = [real(1, 0), real(6, 2), real(11, 1)];
    expect(pictures[0]!.traffic.stretches.length).toBeGreaterThan(pictures[1]!.traffic.stretches.length);
    everyOne(pictures);
  });
});

test('what stays the same is not written again', () => {
  const hour = pack([picture(1, [says('a', 'QUEUE'), says('b', 'FOG')]), picture(6, [says('a', 'QUEUE'), says('b', 'ICE')])]);
  expect(hour.steps).toHaveLength(1);
  expect(hour.steps[0]!.lit).toEqual({ set: [says('b', 'ICE')], gone: [] });
  expect(hour.steps[0]).not.toHaveProperty('issues');
  expect(hour.steps[0]).not.toHaveProperty('signsFile');
});

test('between two pictures the earlier one holds; before the first there is none', () => {
  const first = picture(6, [says('a', 'QUEUE')]);
  const hour = pack([first, picture(11, [])]);
  expect(pictureAt(hour, '2026-12-18T17:10:59Z')).toEqual(first);
  expect(pictureAt(hour, '2026-12-18T17:06Z')).toBeNull();
  expect(pictureAt(hour, '2026-12-18T17:07Z')).toEqual(first);
});

test('an hour of which nothing is known has no picture', () => {
  expect(pictureAt(pack([]), time(30))).toBeNull();
});

test('a picture given back can be changed without changing the next', () => {
  const pictures = [picture(1, [says('a', 'QUEUE')], ['M1/x'])];
  const hour = pack(pictures);
  pictureAt(hour, time(1))!.lit.length = 0;
  expect(pictureAt(hour, time(1))).toEqual(pictures[0]);
});
