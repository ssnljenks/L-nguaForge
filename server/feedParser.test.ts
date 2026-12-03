import test from 'node:test';
import assert from 'node:assert/strict';
import {
  capWordsPreservingParagraphs,
  decodeHtmlEntities,
  htmlToParagraphText,
  htmlToText,
  parseFeedXml,
} from './feedParser.ts';

const rss = (items: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Feed</title>${items}</channel></rss>`;

test('numeric and named entities decode once, without double-decoding (REVIEW L-2)', () => {
  const [item] = parseFeedXml(
    rss(
      `<item><title>Acci&#243;n &amp; reacci&#xF3;n en S&#227;o Paulo</title><link>https://news.test/1</link>` +
        `<description>Caf&amp;eacute; con a&amp;ntilde;o &#8212; &amp;quot;ol&amp;eacute;&amp;quot;. Tom &amp;amp; Jerry. Literal &amp;amp;lt;b&amp;amp;gt; text.</description></item>`
    ),
    'text'
  );
  assert.equal(item.title, 'Acción & reacción en São Paulo');
  assert.equal(item.description, 'Café con año — "olé". Tom & Jerry. Literal &lt;b&gt; text.');
});

test('escaped HTML in descriptions and Atom content is stripped to text (REVIEW L-2)', () => {
  const [rssItem] = parseFeedXml(
    rss(
      `<item><title>T</title><link>https://news.test/2</link><description>&lt;p&gt;Primer &lt;b&gt;p&#225;rrafo&lt;/b&gt;.&lt;/p&gt;&lt;p&gt;Segundo&amp;nbsp;p&amp;aacute;rrafo.&lt;/p&gt;</description></item>`
    ),
    'text'
  );
  assert.equal(rssItem.description, 'Primer párrafo.\n\nSegundo párrafo.');

  const [atom] = parseFeedXml(
    `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title type="html">Not&#237;cia</title>` +
      `<link rel="enclosure" href="https://news.test/a.mp3"/><link rel="alternate" href="https://news.test/e"/>` +
      `<content type="html">&lt;p&gt;Texto &amp;amp; m&#225;s&lt;/p&gt;</content><updated>2026-11-03T10:00:00Z</updated></entry></feed>`,
    'text'
  );
  assert.deepEqual(atom, {
    title: 'Notícia',
    link: 'https://news.test/e',
    description: 'Texto & más',
    pubDate: '2026-11-03T10:00:00Z',
    audioUrl: undefined,
    durationSeconds: undefined,
  });
});

test('CDATA content is taken verbatim and only HTML-decoded (REVIEW L-2)', () => {
  const [item] = parseFeedXml(
    rss(
      `<item><title><![CDATA[Elecciones & <em>debate</em>]]></title><link><![CDATA[https://news.test/3]]></link>` +
        `<description><![CDATA[<p>Caf&eacute; &amp; t&#233;</p>]]></description><dc:date>2026-11-01</dc:date></item>`
    ),
    'text'
  );
  assert.equal(item.title, 'Elecciones & debate');
  assert.equal(item.link, 'https://news.test/3');
  assert.equal(item.description, 'Café & té');
  assert.equal(item.pubDate, '2026-11-01');
});

test('RSS 1.0, guid permalinks, audio enclosures and durations (REVIEW L-2)', () => {
  const rdf = parseFeedXml(
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"><item><title>R</title><link>https://news.test/r</link><description>d</description></item></rdf:RDF>`,
    'text'
  );
  assert.equal(rdf[0].link, 'https://news.test/r');

  const [guidItem] = parseFeedXml(rss(`<item><title>G</title><guid>https://news.test/g</guid></item>`), 'text');
  assert.equal(guidItem.link, 'https://news.test/g');
  assert.equal(
    parseFeedXml(rss(`<item><title>G</title><guid isPermaLink="false">https://news.test/g</guid></item>`), 'text')
      .length,
    0
  );

  const audio = parseFeedXml(
    rss(
      `<item><title>A</title><link>https://radio.test/1</link><enclosure url="https://radio.test/i.jpg" type="image/jpeg"/><enclosure url="https://radio.test/1.mp3" type="audio/mpeg" length="1"/><itunes:duration>1:02:03</itunes:duration></item>` +
        `<item><title>B</title><link>https://radio.test/2</link></item>`
    ),
    'audio'
  );
  assert.deepEqual(
    audio.map((i) => [i.title, i.audioUrl, i.durationSeconds]),
    [['A', 'https://radio.test/1.mp3', 3723]]
  );
});

test('malformed XML and entity bombs yield no items instead of throwing or hanging (REVIEW L-2)', () => {
  assert.deepEqual(parseFeedXml('not xml at all <<<', 'text'), []);
  const bomb =
    '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lollollollollollollollollollol">' +
    Array.from({length: 8}, (_, i) => `<!ENTITY lol${i + 1} "${`&lol${i || ''};`.repeat(10)}">`).join('') +
    ']><rss><channel><item><title>&lol8;</title><link>https://news.test/b</link></item></channel></rss>';
  const started = Date.now();
  const items = parseFeedXml(bomb, 'text');
  assert.ok(Date.now() - started < 2000);
  assert.ok(items.every((i) => i.title.length < 300_000));
});

test('htmlToText and decodeHtmlEntities leave unknown entities alone', () => {
  assert.equal(decodeHtmlEntities('&unknown; &#0; &#xD800; &eacute;'), '&unknown; &#0; &#xD800; é');
  assert.equal(htmlToText('<p>a</p><!-- c --><br/>b'), 'a b');
});

test('prefers longer content:encoded over short description and drops figure captions', () => {
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Feed</title>` +
    `<item><title>Crónica</title><link>https://news.test/full</link>` +
    `<description>Resumen corto.</description>` +
    `<content:encoded><![CDATA[<figure><img src="x.jpg"/><figcaption>Foto de archivo.</figcaption></figure>` +
    `<p>Las autoridades anunciaron un acuerdo regional para modernizar el transporte ferroviario entre tres provincias.</p>]]></content:encoded>` +
    `</item></channel></rss>`;
  const [item] = parseFeedXml(xml, 'text');
  assert.equal(
    item.description,
    'Las autoridades anunciaron un acuerdo regional para modernizar el transporte ferroviario entre tres provincias.'
  );
  assert.ok(!item.description.includes('Foto de archivo'));
});

test('htmlToParagraphText and capWordsPreservingParagraphs keep paragraph breaks intact and drop non-prose captions', () => {
  const html =
    '<p class="originally-published"><small>Originalmente publicado en Global Voices</small></p>' +
    '<div class="wp-caption aligncenter"><img src="x.jpg"/><p class="wp-caption-text">Foto de archivo.</p></div>' +
    '<p>Primer <em>párrafo</em> con varias palabras clave.</p>' +
    '<p>Segundo párrafo con más detalles sobre la reforma.</p>' +
    '<p>Tercer párrafo que analiza el contexto político.</p>';
  const text = htmlToParagraphText(html);
  assert.equal(
    text,
    'Primer párrafo con varias palabras clave.\n\nSegundo párrafo con más detalles sobre la reforma.\n\nTercer párrafo que analiza el contexto político.'
  );
  const capped = capWordsPreservingParagraphs(text, 10);
  assert.ok(capped.includes('\n\n'), 'keeps paragraph break even when capped');
  assert.ok(capped.endsWith('…'));
});

test('extracts RSS dc:creator, Atom author names, and RSS email-wrapped authors while omitting bare emails', () => {
  const items = parseFeedXml(
    rss(
      `<item><title>Uno</title><link>https://news.test/1</link><dc:creator><![CDATA[Laura Vidal]]></dc:creator><description>Texto.</description></item>` +
        `<item><title>Dos</title><link>https://news.test/2</link><dc:creator>Por Ana Silva</dc:creator><dc:creator>Ana Silva</dc:creator><dc:creator>Carlos Ruiz</dc:creator><description>Texto.</description></item>` +
        `<item><title>Tres</title><link>https://news.test/3</link><author>desk@news.test (María Gómez)</author><description>Texto.</description></item>` +
        `<item><title>Cuatro</title><link>https://news.test/4</link><author>solo-email@news.test</author><description>Texto.</description></item>` +
        `<item><title>Cinco</title><link>https://news.test/5</link><description>Sin autor.</description></item>`
    ),
    'text'
  );
  assert.equal(items[0].author, 'Laura Vidal');
  assert.equal(items[1].author, 'Ana Silva, Carlos Ruiz');
  assert.equal(items[2].author, 'María Gómez');
  assert.equal(items[3].author, undefined, 'bare email addresses are not exposed as bylines');
  assert.equal(items[4].author, undefined, 'missing author stays undefined');

  const [atom] = parseFeedXml(
    `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Atom</title>` +
      `<link rel="alternate" href="https://news.test/atom"/>` +
      `<author><name>João Pereira</name><email>joao@news.test</email></author>` +
      `<content>Corpo do artigo.</content></entry></feed>`,
    'text'
  );
  assert.equal(atom.author, 'João Pereira');
});
