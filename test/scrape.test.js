import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseUrl,
  isPrivateAddress,
  assertPublicHost,
  extractPage,
  truncateText,
  ScrapeError,
  MAX_TEXT_CHARS,
} from '../lib/scrape.js';

test('parseUrl adds https to a bare domain', () => {
  assert.equal(parseUrl('example.com/post').href, 'https://example.com/post');
});

test('parseUrl keeps an explicit http address', () => {
  assert.equal(parseUrl(' http://example.com ').href, 'http://example.com/');
});

test('parseUrl rejects empty input', () => {
  assert.throws(() => parseUrl('   '), ScrapeError);
  assert.throws(() => parseUrl(undefined), ScrapeError);
});

test('parseUrl rejects non-web schemes', () => {
  assert.throws(() => parseUrl('ftp://example.com/file'), ScrapeError);
  assert.throws(() => parseUrl('javascript:alert(1)'), ScrapeError);
});

test('parseUrl rejects addresses with credentials', () => {
  assert.throws(() => parseUrl('https://user:pass@example.com'), ScrapeError);
});

test('isPrivateAddress flags loopback, private and reserved addresses', () => {
  for (const ip of [
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.5',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::',
    'fd00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
  ]) {
    assert.equal(isPrivateAddress(ip), true, `${ip} should be private`);
  }
});

test('isPrivateAddress allows ordinary public addresses', () => {
  for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111']) {
    assert.equal(isPrivateAddress(ip), false, `${ip} should be public`);
  }
});

test('assertPublicHost refuses loopback literals and localhost', async () => {
  await assert.rejects(assertPublicHost('127.0.0.1'), ScrapeError);
  await assert.rejects(assertPublicHost('[::1]'), ScrapeError);
  await assert.rejects(assertPublicHost('localhost'), ScrapeError);
});

test('extractPage keeps the article text and drops navigation and scripts', () => {
  const html = `
    <html>
      <head><title>  Tide charts &amp; the moon  </title></head>
      <body>
        <nav><a>Home</a><a>Archive</a></nav>
        <script>var secret = "do not show";</script>
        <article>
          <h1>Why tides change</h1>
          <p>Tides rise and fall about twice a day
             because the moon pulls on the oceans.</p>
          <p>The sun adds a smaller pull that shifts the timing.</p>
          <ul><li>Spring tides come with new and full moons.</li></ul>
        </article>
        <footer>Copyright notice</footer>
      </body>
    </html>`;

  const page = extractPage(html, new URL('https://example.com/tides'));

  assert.equal(page.title, 'Tide charts & the moon');
  assert.match(page.text, /Why tides change/);
  assert.match(page.text, /Tides rise and fall about twice a day because the moon pulls on the oceans\./);
  assert.match(page.text, /Spring tides come with new and full moons\./);
  assert.doesNotMatch(page.text, /Home/);
  assert.doesNotMatch(page.text, /secret/);
  assert.doesNotMatch(page.text, /Copyright/);
  assert.equal(page.truncated, false);
  assert.ok(page.wordCount > 20);
});

test('extractPage skips link-heavy lists such as language menus', () => {
  const menu = Array.from({ length: 30 }, (_, i) =>
    `<li><a href="/lang/${i}">Language ${i}</a></li>`,
  ).join('');
  const prose = 'Plain sentences keep flowing so the page has enough text to count as an article. '.repeat(6);
  const html = `<html><body><main>
    <ul>${menu}</ul>
    <p>Tides are caused by the moon and the sun pulling on the water of the oceans.</p>
    <p>${prose}</p>
  </main></body></html>`;

  const page = extractPage(html, new URL('https://example.com/'));

  assert.doesNotMatch(page.text, /Language 3/);
  assert.match(page.text, /Tides are caused by the moon/);
});

test('extractPage falls back to the body and the hostname as title', () => {
  const paragraphs = Array.from({ length: 12 }, (_, i) =>
    `<p>Paragraph ${i} has enough words to count as readable text on a plain page.</p>`,
  ).join('');
  const html = `<html><body><div>${paragraphs}</div></body></html>`;

  const page = extractPage(html, new URL('https://plain.example.org/notes'));

  assert.equal(page.title, 'plain.example.org');
  assert.match(page.text, /Paragraph 0 has enough words/);
  assert.match(page.text, /Paragraph 11 has enough words/);
});

test('truncateText cuts long text at a paragraph break', () => {
  const block = 'A sentence that repeats to fill the page. '.repeat(20).trim();
  const long = Array.from({ length: 40 }, () => block).join('\n\n');

  const result = truncateText(long);

  assert.equal(result.truncated, true);
  assert.ok(result.text.length <= MAX_TEXT_CHARS);
  assert.ok(!result.text.endsWith('\n'));
  assert.ok(long.startsWith(result.text));
});

test('truncateText leaves short text alone', () => {
  assert.deepEqual(truncateText('Short page.'), { text: 'Short page.', truncated: false });
});
