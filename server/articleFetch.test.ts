import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ArticleFetcher,
  extractArticleParagraphs,
  isPathAllowed,
  MAX_ARTICLE_EXCERPT_WORDS,
  pageForbidsReuse,
  parseRobotsTxt,
} from './articleFetch.ts';

const P1 =
  'El gobierno anunció este martes un plan para ampliar la red de bibliotecas públicas en los barrios de la capital.';
const P2 =
  'La medida incluye horarios extendidos los fines de semana, talleres de lectura para niños y acceso gratuito a internet.';
const P3 = 'Según el ministerio, la iniciativa costará doce millones de pesos y comenzará en marzo en cinco ciudades.';

const articleHtml = (extraHead = '') => `<!doctype html><html><head><meta charset="utf-8">${extraHead}</head><body>
<nav><p>Inicio · Política · Economía · Deportes · Cultura · Opinión · Suscríbase hoy mismo</p></nav>
<header><p>Edición impresa del martes y boletines especiales para suscriptores digitales</p></header>
<article><h1>Bibliotecas</h1>
<p>${P1}</p>
<figure><p>Foto: archivo del diario con una descripción larga de la imagen principal de la nota</p></figure>
<p>Compartir</p>
<p>${P2.replace('niños', '<a href="/x">niños</a>')}</p>
<script>var p = "<p>no es texto del artículo, es código del sitio web que no debe aparecer</p>";</script>
<p>${P3.replace('doce', '<strong>doce</strong>').replace('&', '&amp;')}</p>
</article>
<footer><p>Todos los derechos reservados. Prohibida su reproducción total o parcial sin permiso.</p></footer>
</body></html>`;

test('robots.txt: our own group wins over *, longest rule wins, Allow wins ties, wildcards and $ work', () => {
  const rules = parseRobotsTxt(`
User-agent: *
Disallow: /

User-agent: LinguaForgeBot
User-agent: OtherBot
Disallow: /privado/
Allow: /privado/publico
Disallow: /*.pdf$
`);
  assert.equal(isPathAllowed(rules, '/noticias/a1'), true, 'own group allows, despite * disallowing all');
  assert.equal(isPathAllowed(rules, '/privado/x'), false);
  assert.equal(isPathAllowed(rules, '/privado/publico/nota'), true, 'longer Allow beats shorter Disallow');
  assert.equal(isPathAllowed(rules, '/docs/informe.pdf'), false);
  assert.equal(isPathAllowed(rules, '/docs/informe.pdf?x=1'), true, '$ anchors the end');

  const star = parseRobotsTxt('User-agent: *\nDisallow: /noticias/\nDisallow:\n');
  assert.equal(isPathAllowed(star, '/noticias/a1'), false, 'falls back to the * group');
  assert.equal(isPathAllowed(parseRobotsTxt('User-agent: *\nDisallow:\n'), '/x'), true, 'empty Disallow allows all');
  assert.equal(isPathAllowed([], '/x'), true);
});

test('pages that forbid reuse (robots meta or X-Robots-Tag) are refused', () => {
  assert.equal(pageForbidsReuse(articleHtml(), null), false);
  assert.equal(pageForbidsReuse(articleHtml('<meta name="robots" content="index, noarchive">'), null), true);
  assert.equal(pageForbidsReuse(articleHtml('<meta content="noai" name="LinguaForgeBot">'), null), true);
  assert.equal(pageForbidsReuse(articleHtml('<meta name="googlebot" content="nosnippet">'), null), false);
  assert.equal(pageForbidsReuse(articleHtml(), 'nosnippet'), true);
});

test('article paragraphs come out unmodified: tags removed, entities decoded, boilerplate and scripts skipped', () => {
  assert.equal(extractArticleParagraphs(articleHtml()), [P1, P2, P3].join('\n\n'));

  // Whole paragraphs only, up to the cap; the first one is always kept.
  const many = `<article>${Array.from({length: 40}, (_, i) => `<p>${P1} (${i})</p>`).join('')}</article>`;
  const text = extractArticleParagraphs(many);
  const words = text.split(/\s+/).length;
  assert.ok(words <= MAX_ARTICLE_EXCERPT_WORDS, `${words} words`);
  assert.ok(
    text.split('\n\n').every((p) => p.startsWith(P1)),
    'no paragraph is cut'
  );
  assert.equal(extractArticleParagraphs('<article><p>Corto.</p></article>'), '');
});

function fakeWeb(
  pages: Record<string, {status?: number; body?: string; type?: string; headers?: Record<string, string>}>
) {
  const requested: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    requested.push(url);
    const page = pages[url];
    if (!page) return new Response('not found', {status: 404});
    return new Response(page.body ?? '', {
      status: page.status ?? 200,
      headers: {'content-type': page.type ?? 'text/html; charset=utf-8', ...(page.headers ?? {})},
    });
  }) as typeof fetch;
  return {fetchImpl, requested};
}
const publicHost = async () => ['93.184.216.34'];

test('ArticleFetcher: fetches when robots allow, caches, and never fetches pages robots.txt disallows', async () => {
  const web = fakeWeb({
    'https://diario.test/robots.txt': {type: 'text/plain', body: 'User-agent: *\nDisallow: /suscriptores/\n'},
    'https://diario.test/noticias/a1': {body: articleHtml()},
    'https://diario.test/suscriptores/a2': {body: articleHtml()},
  });
  const fetcher = new ArticleFetcher({fetchImpl: web.fetchImpl, resolveHost: publicHost});

  const ok = await fetcher.fetchExcerpt('https://diario.test/noticias/a1');
  assert.equal(ok?.text, [P1, P2, P3].join('\n\n'));
  assert.equal(ok?.url, 'https://diario.test/noticias/a1');
  await fetcher.fetchExcerpt('https://diario.test/noticias/a1');
  assert.equal(web.requested.filter((u) => u.endsWith('/a1')).length, 1, 'second call served from memory');

  assert.equal(await fetcher.fetchExcerpt('https://diario.test/suscriptores/a2'), null);
  assert.ok(!web.requested.includes('https://diario.test/suscriptores/a2'), 'disallowed page never requested');
  assert.equal(web.requested.filter((u) => u.endsWith('/robots.txt')).length, 1, 'robots.txt cached per site');
});

test('ArticleFetcher falls back (null) on robots 5xx, meta noarchive, non-HTML, HTTP errors and private hosts', async () => {
  const web = fakeWeb({
    'https://caido.test/robots.txt': {status: 503},
    'https://caido.test/a': {body: articleHtml()},
    'https://meta.test/a': {body: articleHtml('<meta name="robots" content="noarchive">')},
    'https://pdf.test/a': {type: 'application/pdf', body: '%PDF'},
    'https://gone.test/a': {status: 410},
  });
  const fetcher = new ArticleFetcher({fetchImpl: web.fetchImpl, resolveHost: publicHost});
  assert.equal(await fetcher.fetchExcerpt('https://caido.test/a'), null, 'robots 5xx: site off limits');
  assert.ok(!web.requested.includes('https://caido.test/a'));
  assert.equal(await fetcher.fetchExcerpt('https://meta.test/a'), null);
  assert.equal(await fetcher.fetchExcerpt('https://pdf.test/a'), null);
  assert.equal(await fetcher.fetchExcerpt('https://gone.test/a'), null);

  const internal = new ArticleFetcher({fetchImpl: web.fetchImpl, resolveHost: async () => ['10.0.0.5']});
  assert.equal(await internal.fetchExcerpt('https://intranet.test/a'), null);
  assert.ok(!web.requested.some((u) => u.startsWith('https://intranet.test')), 'private address never contacted');
});
