import {
  AthenaClient, GetQueryExecutionCommand, GetQueryResultsCommand, StartQueryExecutionCommand, StopQueryExecutionCommand,
} from '@aws-sdk/client-athena';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { runQuery, sumsFromRows, sumsQueries } from '../../src/history/queries.ts';

const athena = mockClient(AthenaClient);
beforeEach(() => {
  vi.useFakeTimers();
  athena.reset();
  athena.on(StartQueryExecutionCommand).resolves({ QueryExecutionId: 'q1' });
  athena.on(StopQueryExecutionCommand).resolves({});
});
afterEach(() => { vi.useRealTimers(); });

const state = (State: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED', StateChangeReason?: string) => ({ QueryExecution: { Status: { State, StateChangeReason } } });
const row = (...values: (string | undefined)[]) => ({ Data: values.map(VarCharValue => ({ VarCharValue })) });
const ResultSetMetadata = { ColumnInfo: [{ Name: 'stretch', Type: 'varchar' }, { Name: 'queued', Type: 'bigint' }] };
/** Runs the query with the clock moving by itself; a failure is given back. */
async function query(timeLeftMs = () => 300_000): Promise<Record<string, string>[] | Error> {
  const done = runQuery(new AthenaClient({}), { sql: 'SELECT 1', workgroup: 'wg', timeLeftMs }).catch((e: unknown) => e as Error);
  await vi.advanceTimersByTimeAsync(60_000);
  return done;
}

test('waits for the query, then reads all pages; the heading is no row and nothing is an empty text', async () => {
  athena.on(GetQueryExecutionCommand).resolvesOnce(state('QUEUED')).resolvesOnce(state('RUNNING')).resolves(state('SUCCEEDED'));
  athena.on(GetQueryResultsCommand, { QueryExecutionId: 'q1', NextToken: undefined })
    .resolves({ ResultSet: { ResultSetMetadata, Rows: [row('stretch', 'queued'), row('a', '1')] }, NextToken: 'more' });
  athena.on(GetQueryResultsCommand, { QueryExecutionId: 'q1', NextToken: 'more' }).resolves({ ResultSet: { ResultSetMetadata, Rows: [row('b', undefined)] } });
  expect(await query()).toEqual([{ stretch: 'a', queued: '1' }, { stretch: 'b', queued: '' }]);
  expect(athena.commandCalls(StartQueryExecutionCommand)[0]!.args[0].input).toEqual({ QueryString: 'SELECT 1', WorkGroup: 'wg' });
  expect(athena.commandCalls(GetQueryExecutionCommand)).toHaveLength(3);
});

test('a failed query throws with what Athena says', async () => {
  athena.on(GetQueryExecutionCommand).resolves(state('FAILED', 'SYNTAX_ERROR: line 1'));
  expect(await query()).toEqual(new Error('The query ended FAILED: SYNTAX_ERROR: line 1'));
});

test('a query that would outlive the Lambda is stopped', async () => {
  athena.on(GetQueryExecutionCommand).resolves(state('RUNNING'));
  let left = 13_000;
  expect(await query(() => (left -= 1_000))).toEqual(new Error('Out of time: the query was stopped'));
  expect(athena.commandCalls(StopQueryExecutionCommand)[0]!.args[0].input).toEqual({ QueryExecutionId: 'q1' });
});

test('rows become sums', () => {
  const sums = sumsFromRows({
    coverage: [{ since: '2026-12-18', days: '3', known: '{"0":60,"167":120}', counted: '{"0":1,"167":0}' }],
    stretches: [
      { stretch: 'b', queued: '5430000', slow: '29999', minutes: '{"17":5430000}', usual: '{"17":1}' },
      { stretch: 'a', queued: '0', slow: '60000', minutes: '', usual: '' },
    ],
    times: [{ stretch: 'b', times: '2', longest: '3600000', start: '2026-12-18T16:40:00.000Z' }],
    closed: [{ stretch: 'a', days: '2' }, { stretch: 'c', days: '1' }],
  });
  expect(sums).toMatchObject({ since: '2026-12-18', days: 3 });
  expect([sums.knownMinutes[0], sums.knownMinutes[1], sums.knownMinutes[167], sums.knownMinutes.length]).toEqual([60, 0, 120, 168]);
  expect([sums.countedDays[0], sums.countedDays[167], sums.countedDays.length]).toEqual([1, 0, 168]);
  expect(sums.stretches.map(s => s.stretch)).toEqual(['a', 'b', 'c']);
  expect(sums.stretches[0]).toMatchObject({ queuedMinutes: 0, slowMinutes: 1, timesQueued: 0, longestMinutes: 0, longestStart: null, closedDays: 2 });
  expect(sums.stretches[1]).toMatchObject({ queuedMinutes: 91, slowMinutes: 0, timesQueued: 2, longestMinutes: 60, longestStart: '2026-12-18T16:40:00.000Z', closedDays: 0 });
  expect([sums.stretches[1]!.minutes[17], sums.stretches[1]!.usualDays[17], sums.stretches[1]!.minutes.length]).toEqual([91, 1, 168]);
  expect(sums.stretches[2]).toMatchObject({ queuedMinutes: 0, closedDays: 1, minutes: Array(168).fill(0) });
});

test('no row of coverage is an error, not an empty list', () => {
  expect(() => sumsFromRows({ coverage: [], stretches: [], times: [], closed: [] })).toThrow(/coverage/);
});

const asked = { database: 'motorway_signs_staging', today: '2027-02-12', notUsual: ['2026-12-25', '2027-01-01'] };

test('every query reads only the days from 57 back, of each table it uses', () => {
  for (const sql of Object.values(sumsQueries(asked))) {
    const tables = sql.match(/FROM "motorway_signs_staging"\."\w+"/g)!;
    expect(tables.length).toBeGreaterThan(0);
    expect(sql.match(/FROM "motorway_signs_staging"\."\w+"\s+WHERE day >= '2026-12-17' AND day <= '2027-02-12'/g)).toHaveLength(tables.length);
  }
});

test('the days that are not usual are left out, and without any the query still reads', () => {
  expect(sumsQueries(asked).stretches).toContain("NOT IN ('2026-12-25', '2027-01-01')");
  expect(sumsQueries({ ...asked, notUsual: [] }).stretches).not.toContain('NOT IN');
});

test('only dates and a plain name get into a query', () => {
  expect(() => sumsQueries({ ...asked, today: "2027-02-12' OR 1=1" })).toThrow(/date/);
  expect(() => sumsQueries({ ...asked, notUsual: ['2026-12-25', "x'"] })).toThrow(/date/);
  expect(() => sumsQueries({ ...asked, database: 'a"b' })).toThrow(/database/);
});
