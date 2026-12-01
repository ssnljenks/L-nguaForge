import {htmlToText} from './feedParser.ts';
import {
  assertPublicHost,
  FeedFetchError,
  isSafeFeedUrl,
  readCapped,
  type ResolveHost,
  resolveHostWithDns,
} from './feedFetch.ts';
import {log} from './logger.ts';

/**
 * On-demand article text for DLPT reading drills.
 *
 * Many RSS feeds carry only a one- or two-sentence snippet. When a learner opens a drill on such an item, and the
 * source is marked `allowArticleFetch` in sources.json (after checking its terms), the server fetches that one
 * article page, if robots.txt allows it, and uses its opening paragraphs, unmodified, as the passage.
 *
 * - Never stored on disk: a small in-memory cache (1 hour, 40 articles) so a retry doesn't refetch.
 * - Only the opening paragraphs (about 450 words): an excerpt, always shown with a link back to the source.
 * - Any failure (robots, meta robots, HTTP, size, no paragraphs) falls back to the RSS snippet.
 */

export const ARTICLE_USER_AGENT_TOKEN = 'LinguaForgeBot';
export const ARTICLE_USER_AGENT = `${ARTICLE_USER_AGENT_TOKEN}/1.0 (language-learning reader; fetches one article when a learner opens it)`;
export const MAX_ARTICLE_BYTES = 2 * 1024 * 1024;
export const ARTICLE_FETCH_TIMEOUT_MS = 8000;
export const MAX_ARTICLE_EXCERPT_WORDS = 450;
const MAX_REDIRECTS = 3;
const ROBOTS_TTL_MS = 6 * 60 * 60_000;
const ARTICLE_TTL_MS = 60 * 60_000;
const MAX_CACHED_ARTICLES = 40;

export interface ArticleFetchOptions {
  fetchImpl?: typeof fetch;
  resolveHost?: ResolveHost;
  timeoutMs?: number;
  now?: () => number;
}

export interface ArticleExcerpt {
  /** Opening paragraphs exactly as published (tags removed, entities decoded), separated by blank lines. */
  text: string;
  /** The page the text came from (after redirects). */
  url: string;
  words: number;
}

// ---------------------------------------------------------------------------
// robots.txt
// ---------------------------------------------------------------------------

interface RobotsRule {
  allow: boolean;
  pattern: string;
}

/** Rules that apply to `agentToken`: its own group if one names it, otherwise the `*` group (RFC 9309). */
export function parseRobotsTxt(text: string, agentToken: string = ARTICLE_USER_AGENT_TOKEN): RobotsRule[] {
  const groups: Array<{agents: string[]; rules: RobotsRule[]}> = [];
  let current: {agents: string[]; rules: RobotsRule[]} | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = {agents: [], rules: []};
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((field === 'allow' || field === 'disallow') && current) {
      lastWasAgent = false;
      if (field === 'disallow' && value === '') continue; // "Disallow:" with no path allows everything
      current.rules.push({allow: field === 'allow', pattern: value});
    } else {
      lastWasAgent = false;
    }
  }
  const token = agentToken.toLowerCase();
  const own = groups.filter((g) => g.agents.some((a) => a !== '*' && token.startsWith(a)));
  const chosen = own.length > 0 ? own : groups.filter((g) => g.agents.includes('*'));
  return chosen.flatMap((g) => g.rules);
}

function patternToRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/** Longest matching rule wins; on a tie Allow wins; no match = allowed. */
export function isPathAllowed(rules: RobotsRule[], pathAndQuery: string): boolean {
  let best: RobotsRule | null = null;
  for (const rule of rules) {
    if (!patternToRegExp(rule.pattern).test(pathAndQuery)) continue;
    if (
      !best ||
      rule.pattern.length > best.pattern.length ||
      (rule.pattern.length === best.pattern.length && rule.allow)
    ) {
      best = rule;
    }
  }
  return best ? best.allow : true;
}

// ---------------------------------------------------------------------------
// Article extraction
// ---------------------------------------------------------------------------

/** Robots meta/header directives that mean "don't reuse this page's text". */
const BLOCKING_DIRECTIVES = /\b(none|noarchive|nosnippet|noai)\b/i;

export function pageForbidsReuse(html: string, xRobotsTag: string | null): boolean {
  if (xRobotsTag && BLOCKING_DIRECTIVES.test(xRobotsTag)) return true;
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const name = /\bname\s*=\s*["']?([\w-]+)/i.exec(tag)?.[1]?.toLowerCase();
    if (name !== 'robots' && name !== ARTICLE_USER_AGENT_TOKEN.toLowerCase()) continue;
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? '';
    if (BLOCKING_DIRECTIVES.test(content)) return true;
  }
  return false;
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * The article's opening paragraphs, unmodified: `<p>` blocks from `<article>` (else `<main>`, else the body), with
 * scripts, navigation, figures and asides removed, and short boilerplate lines skipped. Whole paragraphs only, up to
 * `maxWords` (the first paragraph is always kept whole).
 */
export function extractArticleParagraphs(html: string, maxWords = MAX_ARTICLE_EXCERPT_WORDS): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(
      /<(script|style|noscript|template|svg|figure|figcaption|aside|nav|header|footer|form)\b[\s\S]*?<\/\1>/gi,
      ' '
    );
  const scope =
    /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(cleaned)?.[1] ??
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(cleaned)?.[1] ??
    cleaned;
  const paragraphs: string[] = [];
  let words = 0;
  for (const m of scope.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const text = htmlToText(m[1]);
    if (text.length < 40 || countWords(text) < 6) continue;
    const n = countWords(text);
    if (paragraphs.length > 0 && words + n > maxWords) break;
    paragraphs.push(text);
    words += n;
  }
  return paragraphs.join('\n\n');
}

function decodeHtml(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  const charset =
    /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

// ---------------------------------------------------------------------------
// Fetcher
// ---------------------------------------------------------------------------

export class ArticleFetcher {
  private robots = new Map<string, {rules: RobotsRule[] | 'deny'; at: number}>();
  private articles = new Map<string, {excerpt: ArticleExcerpt | null; at: number}>();
  private readonly fetchImpl: typeof fetch;
  private readonly resolveHost: ResolveHost;
  private readonly timeoutMs: number;
  private readonly now: () => number;

  constructor(options: ArticleFetchOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.resolveHost = options.resolveHost ?? resolveHostWithDns;
    this.timeoutMs = options.timeoutMs ?? ARTICLE_FETCH_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
  }

  /** The article's opening paragraphs, or null (robots, meta robots, HTTP error, no paragraphs). Never throws. */
  async fetchExcerpt(url: string): Promise<ArticleExcerpt | null> {
    const cached = this.articles.get(url);
    if (cached && this.now() - cached.at < ARTICLE_TTL_MS) return cached.excerpt;
    let excerpt: ArticleExcerpt | null = null;
    try {
      excerpt = await this.fetchUncached(url);
    } catch (err) {
      log.info('article_fetch_failed', {
        host: safeHost(url),
        reason: err instanceof Error ? err.message.slice(0, 120) : 'error',
      });
    }
    this.articles.delete(url);
    this.articles.set(url, {excerpt, at: this.now()});
    while (this.articles.size > MAX_CACHED_ARTICLES) {
      const oldest = this.articles.keys().next().value;
      if (oldest === undefined) break;
      this.articles.delete(oldest);
    }
    return excerpt;
  }

  private async robotsAllow(url: URL, signal: AbortSignal): Promise<boolean> {
    const origin = url.origin;
    let entry = this.robots.get(origin);
    if (!entry || this.now() - entry.at > ROBOTS_TTL_MS) {
      let rules: RobotsRule[] | 'deny';
      try {
        const res = await this.fetchImpl(`${origin}/robots.txt`, {
          redirect: 'follow',
          signal,
          headers: {'User-Agent': ARTICLE_USER_AGENT, Accept: 'text/plain'},
        });
        if (res.ok) {
          const bytes = await readCapped(res, 512 * 1024);
          rules = parseRobotsTxt(new TextDecoder('utf-8').decode(bytes));
        } else if (res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 403) {
          await res.body?.cancel().catch(() => {});
          rules = []; // no robots.txt: no restrictions
        } else {
          await res.body?.cancel().catch(() => {});
          rules = 'deny'; // 401/403/5xx: treat the site as off limits (RFC 9309)
        }
      } catch {
        rules = 'deny';
      }
      entry = {rules, at: this.now()};
      this.robots.set(origin, entry);
    }
    return entry.rules !== 'deny' && isPathAllowed(entry.rules, `${url.pathname}${url.search}`);
  }

  private async fetchUncached(startUrl: string): Promise<ArticleExcerpt | null> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    let url = startUrl;
    for (let hop = 0; ; hop++) {
      if (!isSafeFeedUrl(url)) throw new FeedFetchError('unsafe URL');
      const parsed = new URL(url);
      await assertPublicHost(parsed, this.resolveHost);
      if (!(await this.robotsAllow(parsed, signal))) throw new FeedFetchError('disallowed by robots.txt');

      const res = await this.fetchImpl(parsed.href, {
        redirect: 'manual',
        signal,
        headers: {'User-Agent': ARTICLE_USER_AGENT, Accept: 'text/html,application/xhtml+xml'},
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!location || hop >= MAX_REDIRECTS) throw new FeedFetchError('bad redirect');
        url = new URL(location, parsed).href;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new FeedFetchError(`HTTP ${res.status}`);
      }
      const contentType = res.headers.get('content-type') ?? '';
      if (!/text\/html|application\/xhtml\+xml/i.test(contentType)) {
        await res.body?.cancel().catch(() => {});
        throw new FeedFetchError('not HTML');
      }
      const html = decodeHtml(await readCapped(res, MAX_ARTICLE_BYTES), contentType);
      if (pageForbidsReuse(html, res.headers.get('x-robots-tag')))
        throw new FeedFetchError('robots meta forbids reuse');
      const text = extractArticleParagraphs(html);
      if (!text) return null;
      return {text, url: parsed.href, words: countWords(text)};
    }
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return 'invalid';
  }
}
