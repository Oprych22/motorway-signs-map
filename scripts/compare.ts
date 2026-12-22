/** The nightly sums twice, by Athena and by `sumsInCode`, over the rows in the bucket and over made-up ones: `npm run history -- compare`. */
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { AthenaClient } from '@aws-sdk/client-athena';
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { Span } from '../src/history/hour.ts';
import { runQuery, sumsFromRows, sumsQueries, type SumsQueries } from '../src/history/queries.ts';
import { keysUnder } from '../src/history/raw.ts';
import { isUsualDay, sumsInCode, USUAL_DAYS, type Sums } from '../src/history/sums.ts';
import { nextDate, ukDay } from '../src/uk.ts';

export interface Rows { spans: Span[]; coverage: { hour: string; known_minutes: number }[] }

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const AT_ONCE = 20;
const GIVE_UP_MS = 5 * MINUTE;

/** Every number that is not the same, in words. */
export function differences(sql: Sums, code: Sums): string[] {
  const found: string[] = [];
  const look = (name: string, a: unknown, b: unknown): void => {
    if (!isDeepStrictEqual(a, b)) found.push(`${name}: SQL ${JSON.stringify(a)}, code ${JSON.stringify(b)}`);
  };
  for (const key of ['since', 'days', 'knownMinutes', 'countedDays'] as const) look(key, sql[key], code[key]);
  const [inSql, inCode] = [sql, code].map(({ stretches }) => new Map(stretches.map(s => [s.stretch, s])));
  for (const id of new Set([...inSql!.keys(), ...inCode!.keys()])) {
    const [a, b] = [inSql!.get(id), inCode!.get(id)];
    if (!a || !b) found.push(`${id}: only in the ${a ? 'SQL' : 'code'}`);
    else for (const key of Object.keys(b) as (keyof typeof b)[]) look(`${id} ${key}`, a[key], b[key]);
  }
  return found;
}

/**
 * Rows at the edges of the rules: breaks of just under and over 15 minutes, queues about 10 minutes long, hours about
 * 45 minutes known or missing, half minutes to round. The same seed gives the same rows.
 */
export function madeUp(o: { today: string; daysBack: number; stretches: number; seed: number }): Rows {
  let { seed } = o;
  const random = (): number => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const pick = (...from: number[]): number => from[Math.floor(random() * from.length)]!;
  const rows: Rows = { spans: [], coverage: [] };
  const [from, to] = [ukDay(nextDate(o.today, -o.daysBack)).start.getTime(), ukDay(o.today).end.getTime()];
  for (let at = from; at < to; at += HOUR) {
    if (random() > 0.02) rows.coverage.push({ hour: new Date(at).toISOString(), known_minutes: pick(60, 60, 60, 60, 60, 60, 60, 44, 45, 50, 0) });
  }
  const states = ['queue', 'queue', 'queue', 'slow', 'closed'] as const;
  for (let i = 0; i < o.stretches; i += 1) {
    for (let at = from + Math.floor(random() * 600) * MINUTE; at < to;) {
      const end = Math.min(to, at + pick(1, 5, 9, 10, 11, 40, 130) * MINUTE + pick(0, 0, 29_999, 30_000, 1));
      const state = states[Math.floor(random() * states.length)]!;
      // Cut at each UTC hour, as the history job writes them.
      for (let start = at; start < end;) {
        const cut = Math.min(end, (Math.floor(start / HOUR) + 1) * HOUR);
        rows.spans.push({
          stretch: `M${i}/northbound/J1-J2`, state, source: 'signs', cause: 'queue', start: new Date(start).toISOString(), end: new Date(cut).toISOString(),
        });
        start = cut;
      }
      at = Math.round(end + pick(0, 5, 14, 14.99, 15, 16, 60 * 72 * random(), 60 * 96 * random()) * MINUTE);
    }
  }
  return rows;
}

/** The same queries with these rows written in the place of the tables. */
export function withRows(queries: SumsQueries, database: string, { spans, coverage }: Rows): SumsQueries {
  const table = (rows: string[], none: string, columns: string): string =>
    `${rows.length > 0 ? `(VALUES ${rows.join(',')})` : `(SELECT * FROM (VALUES ${none}) WHERE false)`} AS t(${columns})`;
  const spanRows = table(spans.map(s => `('${s.start.slice(0, 10)}','${s.stretch}','${s.state}','${s.start}','${s.end}')`), `('','','','','')`, 'day,stretch,state,"start","end"');
  const hourRows = table(coverage.map(c => `('${c.hour.slice(0, 10)}','${c.hour}',${c.known_minutes})`), `('','',0)`, 'day,"hour",known_minutes');
  return Object.fromEntries(Object.entries(queries as unknown as Record<string, string>)
    .map(([name, sql]) => [name, sql.replaceAll(`"${database}"."spans"`, spanRows).replaceAll(`"${database}"."coverage"`, hourRows)])) as unknown as SumsQueries;
}

/** The rows of the days that the queries look at. */
async function rowsKept(s3: S3Client, bucket: string, today: string): Promise<Rows> {
  const from = nextDate(today, -USUAL_DAYS - 1);
  const read = async <T>(table: string): Promise<T[]> => {
    const keys = (await keysUnder(s3, bucket, `history/${table}/`)).filter(key => {
      const day = /\/day=([\d-]+)\//.exec(key)?.[1] ?? '';
      return day >= from && day <= today;
    });
    const rows: T[] = [];
    for (let i = 0; i < keys.length; i += AT_ONCE) {
      const bodies = await Promise.all(keys.slice(i, i + AT_ONCE).map(async Key =>
        (await s3.send(new GetObjectCommand({ Bucket: bucket, Key }))).Body!.transformToByteArray()));
      for (const body of bodies) for (const line of gunzipSync(body).toString('utf8').split('\n')) if (line) rows.push(JSON.parse(line) as T);
    }
    return rows;
  };
  const [spans, coverage] = await Promise.all([read<Span>('spans'), read<Rows['coverage'][number]>('coverage')]);
  return { spans, coverage };
}

export async function compare(o: {
  s3: S3Client; bucket: string; database: string; workgroup: string; region: string; today: string; bankHolidays: Set<string>;
}): Promise<boolean> {
  const athena = new AthenaClient({ region: o.region });
  const until = Date.now() + GIVE_UP_MS;
  const run = (sql: string) => runQuery(athena, { sql, workgroup: o.workgroup, timeLeftMs: () => until - Date.now() });

  async function one(name: string, rows: Rows, today: string, bankHolidays: Set<string>, inTables: boolean): Promise<boolean> {
    const notUsual = Array.from({ length: USUAL_DAYS }, (_, i) => nextDate(today, i - USUAL_DAYS)).filter(date => !isUsualDay(date, bankHolidays));
    const real = sumsQueries({ database: o.database, today, notUsual });
    const q = inTables ? real : withRows(real, o.database, rows);
    const [coverage, stretches, times, closed] = await Promise.all([run(q.coverage), run(q.stretches), run(q.times), run(q.closed)]);
    const code = sumsInCode({ ...rows, bankHolidays, today });
    const found = differences(sumsFromRows({ coverage, stretches, times, closed }), code);
    console.log(`${found.length === 0 ? 'Same' : `${found.length} DIFFERENCES`}: ${name}, ${rows.spans.length} spans, ${code.stretches.length} stretches, ${code.days} days`);
    for (const words of found.slice(0, 20)) console.log(`  ${words.slice(0, 400)}`);
    return found.length === 0;
  }

  const kept = await rowsKept(o.s3, o.bucket, o.today);
  if (kept.coverage.length === 0) throw new Error(`No rows in ${o.bucket} up to ${o.today}`);
  const made = (name: string, today: string, daysBack: number, holidays: string[], stretches: number): Promise<boolean> =>
    one(`made up, ${name}`, stretches === 0 ? { spans: [], coverage: [] } : madeUp({ today, daysBack, stretches, seed: 7 }), today, new Set(holidays), false);
  const same = await Promise.all([
    one('the rows kept', kept, o.today, o.bankHolidays, true),
    made('Christmas', '2027-02-12', 62, ['2026-12-25', '2026-12-28', '2027-01-01'], 8),
    made('March clocks', '2027-04-10', 62, ['2027-03-26', '2027-03-29'], 8),
    made('October clocks', '2027-11-05', 62, ['2027-08-30'], 8),
    made('one day', '2026-12-19', 1, [], 6),
    made('nothing', '2026-12-19', 1, [], 0),
  ]);
  return same.every(Boolean);
}
