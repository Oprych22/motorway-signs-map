import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { HtmlTagDescriptor, Plugin } from 'vite';

/*
 * What search engines, AI assistants and shared links read: the tags in the head of each page, and robots.txt, sitemap.xml,
 * llms.txt, llms-full.txt and facts.jsonld. All made from the pages themselves when they are built, so they cannot say something else.
 */

/** Production's, also in staging's build: staging is behind a password and sends `noindex`. A test holds it to infra/config.ts. */
export const ORIGIN = 'https://signs.bromputers.co.uk';

/** In the order of the navigation. `changed`: the day its words last changed, for the sitemap. Set it when you change them. */
export const PAGES = [
  { file: 'index.html', path: '/', name: 'Map', changed: '2026-12-22' },
  { file: 'problem-areas.html', path: '/problem-areas.html', name: 'Problem areas', changed: '2026-12-22' },
  { file: 'about.html', path: '/about.html', name: 'About', changed: '2026-12-22' },
] as const;
export type SitePage = (typeof PAGES)[number];

/** The names as in the Bromputers starter kit (astro-client-starter, robots.txt.ts). `*` covers them too; named, the decision can be seen. */
export const AI_CRAWLERS = [
  'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User',
  'Google-Extended', 'Bingbot', 'Applebot', 'Amazonbot', 'DuckAssistBot',
];

const NAME = 'Motorway signs';
const PICTURE_WORDS = "A map of England's motorways with an amber light for each lit sign, and a sign board";

/** As on bromputers.co.uk (src/data/business.ts there). */
const MAKER = {
  '@type': 'Organization',
  '@id': 'https://bromputers.co.uk/#org',
  name: 'Bromputers',
  url: 'https://bromputers.co.uk/',
  logo: 'https://bromputers.co.uk/images/logo-mark-1024.png',
  sameAs: [
    'https://www.linkedin.com/company/bromputers',
    'https://www.google.com/maps?cid=11738024847082399035',
    'https://www.instagram.com/bromputers/',
    'https://clutch.co/profile/bromputers',
    'https://www.freeindex.co.uk/profile(bromputers)_870055.htm',
  ],
};
const WEBSITE = { '@type': 'WebSite', '@id': `${ORIGIN}/#website`, url: `${ORIGIN}/`, name: NAME, inLanguage: 'en-GB', publisher: { '@id': MAKER['@id'] } };

const decode = (text: string): string =>
  text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const plain = (html: string): string => decode(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

const titleOf = (html: string): string => decode(/<title>(.*?)<\/title>/.exec(html)?.[1] ?? '');
const descriptionOf = (html: string): string => decode(/<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? '');

/** The words of a page as Markdown. Where JavaScript writes the page, those for a browser without it, but for the line that says so. */
export function textOf(html: string): string {
  const main = /<main>(.*)<\/main>/s.exec(html)?.[1] ?? '';
  const words = /<noscript>(.*)<\/noscript>/s.exec(main)?.[1] ?? main;
  const blocks = words.replace(/<!--.*?-->|<p class="switched-off">.*?<\/p>/gs, '').matchAll(/<(h[1-6]|p|li|dt|dd)\b[^>]*>(.*?)<\/\1>/gs);
  let text = '';
  let last = '';
  for (const [, tag = '', inner = ''] of blocks) {
    const line = plain(inner.replace(/<a [^>]*?href="([^"]*)"[^>]*>(.*?)<\/a>/gs, (_, href: string, label: string) => `[${label}](${new URL(href, ORIGIN).href})`));
    const mark = tag === 'li' ? '- ' : tag.startsWith('h') ? `${'#'.repeat(Number(tag[1]))} ` : '';
    text += `${text && (tag === 'li' && last === 'li' ? '\n' : '\n\n')}${mark}${line}`;
    last = tag;
  }
  return text;
}

/** The questions on a page with their answers: an h3 and the p after it, under #questions. */
export function questionsIn(html: string): { question: string; answer: string }[] {
  const section = /<section id="questions">(.*?)<\/section>/s.exec(html)?.[1] ?? '';
  return [...section.matchAll(/<h3>(.*?)<\/h3>\s*<p>(.*?)<\/p>/gs)].map(([, question = '', answer = '']) => ({ question: plain(question), answer: plain(answer) }));
}

function nodesFor(page: SitePage, html: string): object[] {
  const url = ORIGIN + page.path;
  const questions = questionsIn(html);
  return [
    {
      '@type': 'WebPage', '@id': `${url}#page`, url, name: titleOf(html), description: descriptionOf(html), inLanguage: 'en-GB',
      isPartOf: { '@id': WEBSITE['@id'] }, dateModified: page.changed,
    },
    ...(questions.length === 0 ? [] : [{
      '@type': 'FAQPage', '@id': `${url}#questions`, url,
      mainEntity: questions.map(({ question, answer }) => ({ '@type': 'Question', name: question, acceptedAnswer: { '@type': 'Answer', text: answer } })),
    }]),
  ];
}

const graph = (nodes: object[]): object => ({ '@context': 'https://schema.org', '@graph': [MAKER, WEBSITE, ...nodes] });

function tagsFor(page: SitePage, html: string): HtmlTagDescriptor[] {
  const url = ORIGIN + page.path;
  const meta = (kind: 'property' | 'name', key: string, content: string): HtmlTagDescriptor => ({ tag: 'meta', attrs: { [kind]: key, content } });
  return [
    { tag: 'link', attrs: { rel: 'canonical', href: url } },
    meta('property', 'og:type', 'website'),
    meta('property', 'og:site_name', NAME),
    meta('property', 'og:locale', 'en_GB'),
    meta('property', 'og:url', url),
    meta('property', 'og:title', titleOf(html)),
    meta('property', 'og:description', descriptionOf(html)),
    meta('property', 'og:image', `${ORIGIN}/share.png`),
    meta('property', 'og:image:width', '1200'),
    meta('property', 'og:image:height', '630'),
    meta('property', 'og:image:alt', PICTURE_WORDS),
    meta('name', 'twitter:card', 'summary_large_image'),
    // Data, not a script: the content policy has nothing to say about it. No "<", which could end it early.
    { tag: 'script', attrs: { type: 'application/ld+json' }, children: JSON.stringify(graph(nodesFor(page, html))).replace(/</g, '\\u003c') },
  ];
}

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** The same tags as text, for the tests. Vite writes them into the page. */
export const headFor = (page: SitePage, html: string): string =>
  tagsFor(page, html)
    .map(({ tag, attrs, children }) => {
      const open = `<${tag}${Object.entries(attrs ?? {}).map(([name, value]) => ` ${name}="${escape(String(value))}"`).join('')}`;
      return tag === 'script' ? `${open}>${children as string}</script>` : `${open} />`;
    })
    .join('\n');

/** Every file beside the pages, by name. `read` gives the source of a page. */
export function textFiles(read: (file: string) => string): Record<string, string> {
  const pages = PAGES.map(page => ({ ...page, url: ORIGIN + page.path, page, html: read(page.file) }));
  return {
    'robots.txt': [
      '# Search engines and AI crawlers are all welcome.',
      ...AI_CRAWLERS.map(name => `User-agent: ${name}\nAllow: /\n`),
      'User-agent: *\nAllow: /\n',
      `Sitemap: ${ORIGIN}/sitemap.xml`,
      `# In short, for AI assistants: ${ORIGIN}/llms.txt. All the words of the site: ${ORIGIN}/llms-full.txt`,
      '',
    ].join('\n'),
    'sitemap.xml': [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...pages.map(({ url, changed }) => `  <url><loc>${url}</loc><lastmod>${changed}</lastmod></url>`),
      '</urlset>',
      '',
    ].join('\n'),
    'llms.txt': [
      `# ${NAME}`,
      '',
      `> ${descriptionOf(pages[0]!.html)}`,
      '',
      "Powered by National Highways' Transport Data Feeds. Map: © OpenStreetMap contributors. Built and run by Bromputers (https://bromputers.co.uk/). Not a National Highways site.",
      '',
      '## Pages',
      '',
      ...pages.map(({ name, url, html }) => `- [${name}](${url}): ${descriptionOf(html)}`),
      '',
      '## More',
      '',
      `- [All the words of the site](${ORIGIN}/llms-full.txt)`,
      `- [Structured data](${ORIGIN}/facts.jsonld)`,
      '',
    ].join('\n'),
    'llms-full.txt': `${pages.map(({ html, url }) => `# ${titleOf(html)}\n\nPage: ${url}\n\n${textOf(html)}`).join('\n\n---\n\n')}\n`,
    'facts.jsonld': `${JSON.stringify(graph(pages.flatMap(({ page, html }) => nodesFor(page, html))), null, 2)}\n`,
  };
}

/** A page without what it says of local roadworks, for an environment that has none. */
export const withoutRoadworks = (html: string): string => html.replace(/[^\S\n]*<!-- roadworks -->.*?<!-- end of roadworks -->\n?/gs, '');

/** `ROADWORKS=false` in the environment (scripts/deploy-site.sh) leaves local roadworks out of every page and file. */
export function siteFiles(roadworks = process.env['ROADWORKS'] !== 'false'): Plugin {
  const fit = roadworks ? (html: string): string => html : withoutRoadworks;
  const read = (file: string): string => fit(readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8'));
  return {
    name: 'site-files',
    transformIndexHtml(html, { path }) {
      const page = PAGES.find(({ file }) => path === `/${file}`);
      // At the end of the head: a browser looks for the character set in the first 1,024 bytes only.
      return page && { html: fit(html), tags: tagsFor(page, read(page.file)).map(tag => ({ ...tag, injectTo: 'head' as const })) };
    },
    generateBundle() {
      for (const [fileName, source] of Object.entries(textFiles(read))) this.emitFile({ type: 'asset', fileName, source });
    },
  };
}
