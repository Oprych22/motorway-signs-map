import { readFileSync, readdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import diversions from '../data/diversions.json' with { type: 'json' };
import tiles from '../data/tiles.json' with { type: 'json' };
import { CONTENT_POLICY } from '../infra/site-stack.ts';
import type { DaysFile } from '../src/history/types.ts';
import { cellFiles } from '../src/roadworks/publish.ts';
import type { Roadwork } from '../src/roadworks/types.ts';
import type { IssuesFile } from '../src/issues/types.ts';
import { filesWith, trafficFor, type Changes } from './recording.ts';

/** Where build.ts puts the page: apart from web/dist, which the home preview serves. */
export const PAGE = fileURLToPath(new URL('../.local/e2e/page', import.meta.url));

const QUARTER_MS = 15 * 60_000;
const DAY_MS = 96 * QUARTER_MS;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.jsonld': 'application/ld+json',
  '.xml': 'application/xml; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.pbf': 'application/protobuf',
  '.pmtiles': 'application/octet-stream',
};

/** What can go wrong on the way: the connection drops, the server answers with an error, or no answer comes. */
export type Fault = 'drop' | 'error' | 'hang';
export type Part = 'live' | 'history' | 'tiles' | 'junctions' | 'headings' | 'diversions';

const partOf = (path: string): Part | undefined => {
  if (path.startsWith('/live/')) return 'live';
  if (path.startsWith('/history/')) return 'history';
  if (path.startsWith('/tiles/')) return 'tiles';
  if (/^\/(diversions\/|assets\/diversions-)/.test(path)) return 'diversions';
  if (path.startsWith('/assets/junctions-')) return 'junctions';
  return path.startsWith('/assets/bearings-') ? 'headings' : undefined;
};

let files: Map<string, Buffer> | undefined;

/** The built page, and the Birmingham tiles under the name that the page asks for. */
function content(): Map<string, Buffer> {
  if (files) return files;
  files = new Map([
    [`/tiles/${tiles.file}`, readFileSync(new URL('../test/fixtures/roads-birmingham.pmtiles', import.meta.url))],
  ]);
  for (const name of Object.values(diversions.routes)) {
    files.set(`/diversions/${diversions.version}/${name}`, readFileSync(new URL(`../data/diversions/${name}`, import.meta.url)));
  }
  for (const entry of readdirSync(PAGE, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile()) files.set(path.slice(PAGE.length), readFileSync(path));
  }
  return files;
}

/** The whole website on a free port of this machine, with the same content policy as the real one. One for each test. */
export class Site {
  readonly url: string;
  private readonly server: Server;
  private live!: Map<string, () => Buffer>;
  private readonly faults = new Map<Part, Fault>();
  /** How far the traffic picture is behind the signs; undefined: one with nothing on the roads, so no bands or hold-ups. */
  private trafficBehindMs: number | undefined;
  private changes: Changes = {};
  /** Under /history/. undefined: only days.json, so that there is a time bar; null: no history here. */
  private pastFiles: Map<string, Buffer> | null | undefined;
  /** undefined: an empty one, read just now, as the issues reader writes when nothing is wrong anywhere. */
  private issuesFile: IssuesFile | null | undefined;
  private works: Roadwork[] | null = [];
  private waiting: { part: Part; answer: () => void }[] = [];
  /** The paths asked for so far. */
  readonly asked: string[] = [];

  private constructor(server: Server) {
    this.server = server;
    this.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    this.say({});
    server.on('request', (request: IncomingMessage, response: ServerResponse) => this.receive(request, response));
  }

  static async start(): Promise<Site> {
    content();
    const server = createServer();
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    return new Site(server);
  }

  async stop(): Promise<void> {
    const closed = new Promise(done => this.server.close(done));
    this.server.closeAllConnections();
    await closed;
  }

  /**
   * live/issues.json from now on; null: none, as before the issues reader first runs. At the start, an empty one read
   * just now, so that nothing is drawn and the page has nothing to complain about.
   */
  issues(file: IssuesFile | null): void {
    this.issuesFile = file;
    this.say(this.changes);
  }

  /** live/roadworks/ from now on, as the publisher writes it. At the start there are none anywhere; null: no such files here. */
  roadworks(works: Roadwork[] | null): void {
    this.works = works;
    this.say(this.changes);
  }

  /** New words for some signs, from the next latest.json on; the others say what they said in the capture. */
  say(changes: Changes): void {
    this.changes = changes;
    const files = filesWith(changes);
    const { latest, facts } = files;
    this.live = new Map([
      ['/live/latest.json', () => Buffer.from(JSON.stringify({ ...latest, checkedAt: new Date().toISOString() }))],
      [`/live/${latest.signsFile}`, () => Buffer.from(JSON.stringify(facts))],
    ]);
    // Wherever the page is deployed there is a history, and so the time bar.
    if (this.pastFiles === undefined) this.live.set('/history/days.json', () => Buffer.from(JSON.stringify(daysTo(new Date()))));
    for (const [name, body] of this.pastFiles ?? []) this.live.set(`/history/${name}`, () => body);
    const cells = cellFiles(this.works ?? [], new Date());
    for (const [cell, file] of cells) this.live.set(`/live/roadworks/${cell}.json`, () => Buffer.from(JSON.stringify(file)));
    if (this.works) this.live.set('/live/roadworks/index.json', () => Buffer.from(JSON.stringify({
      generatedAt: new Date().toISOString(), heardAt: null, cells: Object.fromEntries([...cells].map(([cell, { hash }]) => [cell, hash])),
    })));
    const traffic = Buffer.from(
      JSON.stringify(
        this.trafficBehindMs === undefined
          ? { basedOn: latest.changedAt, readAt: latest.changedAt, stretches: [], holdUps: [], unread: 0, unplaced: 0 }
          : trafficFor(files, this.trafficBehindMs),
      ),
    );
    this.live.set('/live/traffic.json', () => traffic);
    if (this.issuesFile === undefined) this.live.set('/live/issues.json', () => Buffer.from(JSON.stringify(emptyIssues(new Date()))));
    else if (this.issuesFile) {
      const issues = Buffer.from(JSON.stringify(this.issuesFile));
      this.live.set('/live/issues.json', () => issues);
    }
  }

  /** The files under /history/ by name, from past.ts; null: none at all. */
  history(files: Record<string, unknown> | null): void {
    this.pastFiles = files && new Map(Object.entries(files).map(([name, content]) => [name, Buffer.from(JSON.stringify(content))]));
    this.say(this.changes);
  }

  /** From now on also the traffic picture of what the signs say, as the reader writes it, `behindMs` older than them. */
  traffic(behindMs = 0): void {
    this.trafficBehindMs = behindMs;
    this.say(this.changes);
  }

  fail(part: Part, fault: Fault): void {
    this.faults.set(part, fault);
  }

  /** Works again, also for whoever was still waiting. */
  mend(part: Part): void {
    this.faults.delete(part);
    const ready = this.waiting.filter(one => one.part === part);
    this.waiting = this.waiting.filter(one => one.part !== part);
    for (const { answer } of ready) answer();
  }

  private receive(request: IncomingMessage, response: ServerResponse): void {
    const path = decodeURIComponent(new URL(request.url ?? '/', this.url).pathname);
    this.asked.push(path);
    const answer = (): void => this.answer(path, request, response);
    const part = partOf(path);
    const fault = part && this.faults.get(part);
    if (fault === 'drop') request.socket.destroy();
    else if (fault === 'error') response.writeHead(503).end();
    else if (fault === 'hang') this.waiting.push({ part: part!, answer });
    else answer();
  }

  private answer(path: string, request: IncomingMessage, response: ServerResponse): void {
    const name = path === '/' ? '/index.html' : path;
    const body = this.live.get(name)?.() ?? content().get(name);
    response.setHeader('Content-Security-Policy', CONTENT_POLICY);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', /^\/(assets|tiles)\//.test(name) ? 'public, max-age=31536000, immutable' : 'no-cache');
    if (!body) {
      response.writeHead(404, { 'Content-Type': TYPES['.html'] }).end(content().get('/404.html'));
      return;
    }
    response.setHeader('Content-Type', TYPES[extname(name)] ?? 'text/plain; charset=utf-8');
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
    if (!range) {
      response.writeHead(200).end(body);
      return;
    }
    const [from, to] = [Number(range[1]), Math.min(Number(range[2]), body.length - 1)];
    response.writeHead(206, { 'Content-Range': `bytes ${from}-${to}/${body.length}` }).end(body.subarray(from, to + 1));
  }
}

/** The history as the hour job leaves it: from yesterday's midnight to the last full quarter of an hour, three stretches queueing. */
function daysTo(now: Date): DaysFile {
  const last = Math.floor(now.getTime() / QUARTER_MS) * QUARTER_MS;
  const midnight = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const dates = [midnight - DAY_MS, midnight];
  const quarters = (start: number): (number | null)[] => Array.from({ length: 96 }, (_, i) => (start + i * QUARTER_MS < last ? 3 : null));
  return {
    first: new Date(dates[0]!).toISOString(),
    last: new Date(last).toISOString(),
    days: Object.fromEntries(dates.map(start => [new Date(start).toISOString().slice(0, 10), quarters(start)])),
  };
}

/** What the issues reader writes when no source says anything about the motorways. */
function emptyIssues(now: Date): IssuesFile {
  const read = { readAt: now.toISOString(), late: false };
  return {
    generatedAt: now.toISOString(), sources: { closures: read, weather: read, floods: read }, stretches: [], floods: [],
    counts: { closed: 0, floods: 0, weather: {} }, unplaced: 0,
  };
}
