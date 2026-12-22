import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { production } from '../infra/config.ts';
import { AI_CRAWLERS, headFor, ORIGIN, PAGES, questionsIn, textFiles, textOf, withoutRoadworks } from '../web/site-files.ts';

const read = (file: string): string => readFileSync(`web/${file}`, 'utf8');
const files = textFiles(read);
const pages = PAGES.map(page => ({ ...page, html: read(page.file), head: headFor(page, read(page.file)) }));
const all = [...pages, { file: '404.html', path: '/404.html', html: read('404.html') }];
const jsonIn = (head: string): any => JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(head)![1]!);
const words = (html: string): number =>
  html.replace(/<!--.*?-->/gs, ' ').replace(/<(script|style|template|svg|head)\b.*?<\/\1>/gis, ' ').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;

it('the address is that of production', () => {
  expect(ORIGIN).toBe(`https://${production.site!.domain}`);
});

describe.each(pages)('$file', ({ path, html, head }) => {
  it('has a title and a description that search engines show in full', () => {
    const title = /<title>(.*?)<\/title>/.exec(html)![1]!;
    const description = /<meta name="description" content="([^"]*)"/.exec(html)![1]!;
    expect(title.length).toBeGreaterThan(10);
    expect(title.length).toBeLessThanOrEqual(60);
    expect(description.length).toBeGreaterThanOrEqual(150);
    expect(description.length).toBeLessThanOrEqual(160);
    expect(head).toContain(`<meta property="og:title" content="${title}" />`);
    expect(head).toContain(`<meta property="og:description" content="${description}" />`);
  });

  it('names its one address and its picture', () => {
    expect(head).toContain(`<link rel="canonical" href="${ORIGIN}${path}" />`);
    expect(head).toContain(`<meta property="og:image" content="${ORIGIN}/share.png" />`);
    expect(head).toContain('<meta name="twitter:card" content="summary_large_image" />');
  });

  it('says who is behind it, with the profiles of Bromputers', () => {
    const maker = jsonIn(head)['@graph'].find((node: any) => node['@type'] === 'Organization');
    expect(maker).toMatchObject({ '@id': 'https://bromputers.co.uk/#org', name: 'Bromputers' });
    expect(maker.sameAs.length).toBeGreaterThan(0);
  });
});

describe('every page', () => {
  it.each(all)('$file: one h1, the same credits, and links to the other pages', ({ html }) => {
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toContain("<span>Powered by National Highways' Transport Data Feeds</span>");
    expect(html).toContain('© OpenStreetMap contributors</a>');
    expect(html).toContain('Website built and run by Bromputers</a>');
    const nav = /<nav id="pages" aria-label="Pages">(.*?)<\/nav>/s.exec(html)![1]!;
    expect([...nav.matchAll(/href="([^"]+)"/g)].map(m => m[1])).toEqual(PAGES.map(page => page.path));
  });

  it('a missing page is kept out of search engines, the others are not', () => {
    expect(read('404.html')).toContain('<meta name="robots" content="noindex" />');
    for (const { html, head } of pages) expect(html + head).not.toContain('noindex');
  });

  it('the map says what it is without JavaScript, in 150 words or more', () => {
    expect(words(read('index.html'))).toBeGreaterThanOrEqual(150);
  });
});

it('About says on which day the refuge areas and phones were read, and that nobody knows which phones work', () => {
  const { read: day } = JSON.parse(readFileSync('data/road-features.json', 'utf8')) as { read: string };
  const words = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', dateStyle: 'long' }).format(new Date(day));
  for (const text of [read('about.html'), files['llms-full.txt']]) {
    expect(text).toContain(`read once, on ${words}.`);
    expect(text).toContain('The data does not tell whether a phone works.');
  }
});

describe('questions', () => {
  const html = read('about.html');

  it('are marked up word for word as the page has them', () => {
    const faq = jsonIn(headFor(PAGES.find(page => page.file === 'about.html')!, html))['@graph'].find((node: any) => node['@type'] === 'FAQPage');
    expect(faq.mainEntity).toHaveLength(8);
    expect(faq.mainEntity[0]).toEqual({
      '@type': 'Question', name: 'Is the map live?', acceptedAnswer: { '@type': 'Answer', text: expect.stringMatching(/^Yes\. The signs are read every minute/) },
    });
    for (const { name } of faq.mainEntity) expect(html).toContain(`<h3>${name}</h3>`);
  });

  it('on no other page', () => {
    expect(questionsIn(read('index.html'))).toEqual([]);
    expect(questionsIn(read('problem-areas.html'))).toEqual([]);
  });
});

describe('the files for search engines and assistants', () => {
  it('robots.txt lets everybody in, AI crawlers by name', () => {
    const robots = files['robots.txt']!;
    for (const name of ['GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'PerplexityBot']) expect(AI_CRAWLERS).toContain(name);
    for (const name of [...AI_CRAWLERS, '*']) expect(robots).toContain(`User-agent: ${name}\nAllow: /\n`);
    expect(robots).not.toContain('Disallow');
    expect(robots).toContain(`Sitemap: ${ORIGIN}/sitemap.xml\n`);
  });

  it('sitemap.xml has every page and the day it was last changed', () => {
    const found = [...files['sitemap.xml']!.matchAll(/<loc>(.*?)<\/loc><lastmod>(.*?)<\/lastmod>/g)].map(m => [m[1], m[2]]);
    expect(found).toEqual(PAGES.map(({ path, changed }) => [ORIGIN + path, changed]));
    for (const { changed } of PAGES) expect(changed).toMatch(/^\d{4}-\d\d-\d\d$/);
  });

  it('llms.txt names the pages, llms-full.txt has their words', () => {
    for (const { path } of PAGES) expect(files['llms.txt']).toContain(`(${ORIGIN}${path})`);
    expect(files['llms.txt']).toMatch(/^# Motorway signs\n\n> /);
    expect(files['llms.txt']).toContain("Powered by National Highways' Transport Data Feeds");
    const full = files['llms-full.txt']!;
    expect(full).toContain('### Is the map live?\n\nYes.');
    expect(full).toContain('- Closures on the A282');
    expect(full).not.toMatch(/<\/?[a-z]|&[a-z]+;|Loading|switched off/);
  });

  it('facts.jsonld holds what the pages say about themselves', () => {
    const graph = JSON.parse(files['facts.jsonld']!)['@graph'] as any[];
    expect(graph.map(node => node['@type'])).toEqual(['Organization', 'WebSite', 'WebPage', 'WebPage', 'WebPage', 'FAQPage']);
    expect(new Set(graph.map(node => node['@id'])).size).toBe(graph.length);
  });
});

it('reads the words of a page: headings, lists and full addresses', () => {
  expect(textOf('<nav>no</nav><main><!-- no --><h1>A &amp; B</h1><ul><li>One</li></ul><dl><dt>C</dt><dd>D</dd></dl><p>See\n  <a href="/x">this</a></p></main>'))
    .toBe(`# A & B\n\n- One\n\nC\n\nD\n\nSee [this](${ORIGIN}/x)`);
});

it('the picture for shared links is 1200 by 630', () => {
  expect(existsSync('web/public/share.png')).toBe(true);
  const png = readFileSync('web/public/share.png');
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  expect(png.length).toBeLessThan(600_000);
});

it('without roadworks no page and no file speaks of them, and the rest stays', () => {
  expect(files['llms-full.txt']).toContain('Street Manager');
  const without = textFiles(file => withoutRoadworks(read(file)));
  const about = withoutRoadworks(read('about.html'));
  for (const text of [about, ...Object.values(without)]) expect(text).not.toMatch(/Street Manager|local roadworks|<!-- (?:end of )?roadworks/i);
  expect(about).toContain('Queues and slow traffic</dt>');
  expect(about.match(/<li>/g)!.length).toBe(read('about.html').match(/<li>/g)!.length - 1);
});
