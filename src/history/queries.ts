import {
  GetQueryExecutionCommand, GetQueryResultsCommand, StartQueryExecutionCommand, StopQueryExecutionCommand,
  type AthenaClient, type GetQueryResultsCommandOutput,
} from '@aws-sdk/client-athena';
import { nextDate } from '../uk.ts';
import { ENOUGH_KNOWN, JOIN_MS, minutesOf, PERIOD_DAYS, QUEUED_MS, SLOTS, USUAL_DAYS, type Sums } from './sums.ts';

/** One row of an answer, by column name; what is null in Athena is an empty text. */
export type Row = Record<string, string>;
export interface SumsQueries { coverage: string; stretches: string; times: string; closed: string }

const DATE = /^\d{4}-\d\d-\d\d$/;
/** Athena gets this long to stop a query before the Lambda's own time is up. */
const STOP_BEFORE_MS = 10_000;

/**
 * The sums of `sumsInCode`, in SQL: what is counted and why is written there. `today` is a UK date and is left out.
 * Times come back in milliseconds, so that both round in the same place.
 */
export function sumsQueries(o: { database: string; today: string; notUsual: string[] }): SumsQueries {
  if (!/^\w+$/.test(o.database)) throw new Error(`Not the name of a database: ${o.database}`);
  for (const date of [o.today, ...o.notUsual]) if (!DATE.test(date)) throw new Error(`Not a date: ${date}`);
  const [usualFrom, periodFrom] = [nextDate(o.today, -USUAL_DAYS), nextDate(o.today, -PERIOD_DAYS)];
  // The folders are UTC days. In summer a UK day starts in the one before.
  const from = (table: string): string =>
    `FROM "${o.database}"."${table}" WHERE day >= '${nextDate(o.today, -USUAL_DAYS - 1)}' AND day <= '${o.today}'`;
  const usualDate = o.notUsual.length === 0 ? '' : ` AND date NOT IN (${o.notUsual.map(d => `'${d}'`).join(', ')})`;
  /** The UK date and hour of the week of a moment; Monday 00:00 is 0. */
  const uk = (at: string): string => `CAST(CAST(at_timezone(${at}, 'Europe/London') AS date) AS varchar) AS date,
      (day_of_week(at_timezone(${at}, 'Europe/London')) - 1) * 24 + hour(at_timezone(${at}, 'Europe/London')) AS slot`;
  /** Hour of the week to number, in one column. */
  const bySlot = (value: string, where = 'true'): string =>
    `json_format(CAST(map_agg(CAST(slot AS varchar), ${value}) FILTER (WHERE ${where}) AS json))`;

  const hours = `hours AS (
    SELECT from_iso8601_timestamp("hour") AS at, known_minutes AS known, ${uk('from_iso8601_timestamp("hour")')}
    ${from('coverage')}
  ), dated AS (
    SELECT date, slot, sum(known) AS known FROM hours WHERE date >= '${usualFrom}' AND date < '${o.today}' GROUP BY date, slot
  )`;
  const counts = `known >= ${ENOUGH_KNOWN}${usualDate}`;
  const spans = `spans AS (
    SELECT stretch, state, from_iso8601_timestamp("start") AS began, from_iso8601_timestamp("end") AS ended, ${uk('from_iso8601_timestamp("start")')}
    ${from('spans')}
  )`;
  const inPeriod = `date >= '${periodFrom}' AND date < '${o.today}'`;

  return {
    coverage: `WITH ${hours}, slots AS (
    SELECT slot, sum(IF(date >= '${periodFrom}', known, 0)) AS known, count_if(${counts}) AS counted_days FROM dated GROUP BY slot
  )
  SELECT
    (SELECT coalesce(min(date), '${o.today}') FROM dated WHERE date >= '${periodFrom}' AND known > 0) AS since,
    (SELECT count(DISTINCT date) FROM dated WHERE date >= '${periodFrom}' AND known > 0) AS days,
    ${bySlot('known')} AS known, ${bySlot('counted_days')} AS counted
  FROM slots`,

    stretches: `WITH ${hours}, ${spans}, counted AS (
    SELECT date, slot FROM dated WHERE ${counts}
  ), per_day AS (
    SELECT stretch, date, slot,
      sum(IF(state = 'queue', date_diff('millisecond', began, ended), 0)) AS queued,
      sum(IF(state = 'slow', date_diff('millisecond', began, ended), 0)) AS slow
    FROM spans WHERE date >= '${usualFrom}' AND date < '${o.today}' GROUP BY stretch, date, slot
  ), per_slot AS (
    SELECT p.stretch, p.slot,
      sum(IF(p.date >= '${periodFrom}', p.queued, 0)) AS queued, sum(IF(p.date >= '${periodFrom}', p.slow, 0)) AS slow,
      count_if(p.queued >= ${QUEUED_MS} AND c.date IS NOT NULL) AS usual_days
    FROM per_day p LEFT JOIN counted c ON c.date = p.date AND c.slot = p.slot GROUP BY p.stretch, p.slot
  )
  SELECT stretch, sum(queued) AS queued, sum(slow) AS slow,
    ${bySlot('queued', 'queued > 0')} AS minutes, ${bySlot('usual_days', 'usual_days > 0')} AS usual
  FROM per_slot GROUP BY stretch HAVING sum(queued) + sum(slow) + sum(usual_days) > 0`,

    // Gaps and islands: a queue starts a new time unless it joins the one before, and the starts so far number the times.
    times: `WITH ${hours}, ${spans}, queues AS (
    SELECT stretch, began, ended, lag(ended) OVER (PARTITION BY stretch ORDER BY began) AS before
    FROM spans WHERE state = 'queue' AND ${inPeriod}
  ), gaps AS (
    SELECT q.stretch, q.began, q.ended, CASE
      WHEN q.before IS NULL THEN 1
      WHEN q.began <= q.before THEN 0
      WHEN date_diff('millisecond', q.before, q.began) < ${JOIN_MS} AND a.known >= 60 AND b.known >= 60 THEN 0
      ELSE 1 END AS starts
    FROM queues q
    LEFT JOIN hours a ON a.at = date_trunc('hour', q.before)
    LEFT JOIN hours b ON b.at = date_trunc('hour', q.began - INTERVAL '0.001' SECOND)
  ), numbered AS (
    SELECT stretch, began, ended, sum(starts) OVER (PARTITION BY stretch ORDER BY began ROWS UNBOUNDED PRECEDING) AS number FROM gaps
  ), joined AS (
    SELECT stretch, number, min(began) AS began, sum(date_diff('millisecond', began, ended)) AS queued
    FROM numbered GROUP BY stretch, number
  )
  SELECT stretch, count(*) AS times, max(queued) AS longest, to_iso8601(array_agg(began ORDER BY queued DESC, began)[1]) AS "start"
  FROM joined WHERE queued >= ${QUEUED_MS} GROUP BY stretch`,

    closed: `WITH ${spans}
  SELECT stretch, count(DISTINCT date) AS days FROM spans WHERE state = 'closed' AND ${inPeriod} GROUP BY stretch`,
  };
}

const wait = (ms: number): Promise<void> => new Promise(done => { setTimeout(done, ms); });

/** Runs one query to its end and reads every row. */
export async function runQuery(athena: AthenaClient, o: { sql: string; workgroup: string; timeLeftMs(): number }): Promise<Row[]> {
  const { QueryExecutionId } = await athena.send(new StartQueryExecutionCommand({ QueryString: o.sql, WorkGroup: o.workgroup }));
  for (;;) {
    const { QueryExecution } = await athena.send(new GetQueryExecutionCommand({ QueryExecutionId }));
    const status = QueryExecution?.Status;
    if (status?.State === 'SUCCEEDED') break;
    if (status?.State !== 'QUEUED' && status?.State !== 'RUNNING') {
      throw new Error(`The query ended ${status?.State}: ${status?.StateChangeReason ?? 'no reason given'}`);
    }
    if (o.timeLeftMs() < STOP_BEFORE_MS) {
      await athena.send(new StopQueryExecutionCommand({ QueryExecutionId }));
      throw new Error('Out of time: the query was stopped');
    }
    await wait(1_000);
  }
  const rows: Row[] = [];
  let NextToken: string | undefined;
  let heading = true;
  do {
    const page: GetQueryResultsCommandOutput = await athena.send(new GetQueryResultsCommand({ QueryExecutionId, NextToken }));
    const columns = (page.ResultSet?.ResultSetMetadata?.ColumnInfo ?? []).map(c => c.Name!);
    // The first row of the first page holds the names of the columns.
    for (const { Data } of (page.ResultSet?.Rows ?? []).slice(heading ? 1 : 0)) {
      rows.push(Object.fromEntries(columns.map((name, i) => [name, Data?.[i]?.VarCharValue ?? ''])));
    }
    heading = false;
    NextToken = page.NextToken;
  } while (NextToken);
  return rows;
}

/** `{"17":5}` to 168 numbers. */
function slots(json: string | undefined): number[] {
  const all = Array<number>(SLOTS).fill(0);
  for (const [slot, n] of Object.entries(JSON.parse(json || '{}') as Record<string, number>)) all[Number(slot)] = n;
  return all;
}

/** The answers of the four queries as the same sums that `sumsInCode` makes. */
export function sumsFromRows(rows: Record<keyof SumsQueries, Row[]>): Sums {
  const coverage = rows.coverage[0];
  if (!coverage) throw new Error('The coverage query gave no row');
  const by = (list: Row[]): Map<string, Row> => new Map(list.map(r => [r['stretch']!, r]));
  const [stretches, times, closed] = [by(rows.stretches), by(rows.times), by(rows.closed)];
  return {
    since: coverage['since']!, days: Number(coverage['days']),
    knownMinutes: slots(coverage['known']), countedDays: slots(coverage['counted']),
    stretches: [...new Set([...stretches.keys(), ...times.keys(), ...closed.keys()])].sort().map(stretch => {
      const [sums, time] = [stretches.get(stretch), times.get(stretch)];
      return {
        stretch, queuedMinutes: minutesOf(Number(sums?.['queued'] ?? 0)), slowMinutes: minutesOf(Number(sums?.['slow'] ?? 0)),
        timesQueued: Number(time?.['times'] ?? 0), longestMinutes: minutesOf(Number(time?.['longest'] ?? 0)),
        longestStart: time ? new Date(time['start']!).toISOString() : null, closedDays: Number(closed.get(stretch)?.['days'] ?? 0),
        minutes: slots(sums?.['minutes']).map(minutesOf), usualDays: slots(sums?.['usual']),
      };
    }),
  };
}
