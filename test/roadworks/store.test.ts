import { DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { cellFiles, publishRoadworks } from '../../src/roadworks/publish.ts';
import { dynamoRoadworks, newestOf } from '../../src/roadworks/store.ts';
import type { Change, Roadwork } from '../../src/roadworks/types.ts';

const db = mockClient(DynamoDBDocumentClient);
beforeEach(() => { db.reset(); });
const store = () => dynamoRoadworks(db as unknown as DynamoDBDocumentClient, 'table');
const NOW = new Date('2026-12-01T12:00:00Z');
const work = (ref: string, more: Partial<Roadwork> = {}): Roadwork => ({
  ref, kind: 'lights', lat: 52.51, lon: -1.86, street: 'HIGH STREET', town: 'BIRMINGHAM', who: 'BT', since: '2026-12-01T08:00:00.000Z', until: '2026-12-04', ...more,
});

describe('the store', () => {
  test('works going on have a cell, so that they are in the index; ended ones stay as a marker', async () => {
    db.on(PutCommand).resolves({});
    expect(await store().put({ ref: 'A-01', version: 'v2', work: work('A-01') }, NOW)).toBe(true);
    await store().put({ ref: 'A-01', version: 'v3', work: null }, NOW);
    const [on, ended] = db.commandCalls(PutCommand).map(call => call.args[0].input);
    expect(on).toMatchObject({
      TableName: 'table', Item: { pk: 'WORK#A-01', version: 'v2', cell: '52.5_-2', work: work('A-01') },
      ConditionExpression: 'attribute_not_exists(pk) OR version < :version', ExpressionAttributeValues: { ':version': 'v2' },
    });
    expect(on!.Item!.expires).toBe(Date.parse('2026-12-04') / 1000 + 45 * 86_400);
    expect(ended!.Item).toEqual({ pk: 'WORK#A-01', version: 'v3', expires: NOW.getTime() / 1000 + 45 * 86_400 });
  });

  test('an older message changes nothing; another error is one', async () => {
    db.on(PutCommand).rejectsOnce(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' })).rejects(new Error('down'));
    expect(await store().put({ ref: 'A-01', version: 'v1', work: null }, NOW)).toBe(false);
    await expect(store().put({ ref: 'A-01', version: 'v1', work: null }, NOW)).rejects.toThrow('down');
  });

  test('reads every page of the index', async () => {
    db.on(ScanCommand).resolvesOnce({ Items: [{ work: work('A') }], LastEvaluatedKey: { pk: 'a' } }).resolves({ Items: [{ work: work('B') }] });
    expect((await store().goingOn()).map(w => w.ref)).toEqual(['A', 'B']);
    expect(db.commandCalls(ScanCommand)[1]!.args[0].input).toMatchObject({ IndexName: 'going-on', ExclusiveStartKey: { pk: 'a' } });
  });

  test('when something was last heard', async () => {
    db.on(GetCommand).resolvesOnce({}).resolves({ Item: { pk: 'HEARD', at: 'x' } });
    expect(await store().readHeard()).toBeNull();
    expect(await store().readHeard()).toBe('x');
  });
});

test('of several messages about one permit only the newest is stored', () => {
  const change = (ref: string, version: string): { change: Change } => ({ change: { ref, version, work: null } });
  expect(newestOf([change('A', '2'), change('B', '1'), change('A', '3'), change('A', '1')])).toEqual([change('A', '3'), change('B', '1')]);
});

describe('the publisher', () => {
  const run = async (works: Roadwork[], index: unknown = null) => {
    const write = vi.fn<(key: string, body: unknown) => Promise<void>>(async () => undefined);
    const result = await publishRoadworks({ works: async () => works, heardAt: async () => 'h', readIndex: async () => index, write, now: () => NOW });
    return { result, keys: write.mock.calls.map(([key]) => key), index: write.mock.calls.at(-1)![1] as { cells: Record<string, string> } };
  };

  test('a file for each cell, then the index; the forgotten are left out', async () => {
    const { result, keys, index } = await run([work('B'), work('A'), work('C', { lat: 51.5, lon: 0.1 }), work('D', { until: '2026-11-20' })]);
    expect(keys).toEqual(['live/roadworks/51.5_0.json', 'live/roadworks/52.5_-2.json', 'live/roadworks/index.json']);
    expect(index).toMatchObject({ generatedAt: NOW.toISOString(), heardAt: 'h', cells: { '51.5_0': expect.any(String), '52.5_-2': expect.any(String) } });
    expect(result).toEqual({ works: 3, cells: 2, written: 2, heardAt: 'h' });
  });

  test('writes only cells that changed, whatever order the store gives', async () => {
    const { index } = await run([work('A'), work('B'), work('C', { lat: 51.5, lon: 0.1 })]);
    const reordered = Object.fromEntries(Object.entries(work('A')).reverse()) as unknown as Roadwork;
    const next = await run([work('B'), reordered], index);
    expect(next.keys).toEqual(['live/roadworks/index.json']);
    expect(Object.keys(next.index.cells)).toEqual(['52.5_-2']);
  });

  test('a cell file carries the hash that the index has for it', () => {
    const file = cellFiles([work('B'), work('A')], NOW).get('52.5_-2')!;
    expect(file.works.map(w => w.ref)).toEqual(['A', 'B']);
    expect(file.hash).toMatch(/^[0-9a-f]{12}$/);
  });
});
