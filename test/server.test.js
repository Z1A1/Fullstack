import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { buildPrompt, summarizePage } from '../lib/summarize.js';

const PAGE_URL = 'http://93.184.216.34/articles/rivers';
const PAGE_HTML = `
  <html>
    <head><title>Rivers and their bends</title></head>
    <body>
      <nav>Menu links that should not reach the summary</nav>
      <main>
        <h1>Rivers and their bends</h1>
        ${Array.from({ length: 6 }, (_, i) =>
          `<p>Paragraph ${i}: rivers bend because water erodes the outside edge of each curve while sediment builds on the inside.</p>`,
        ).join('')}
      </main>
    </body>
  </html>`;

const realFetch = globalThis.fetch;
let server;
let base;

// Routes outbound fetches to canned responses so tests never touch the network.
function stubFetch(routes) {
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    for (const [prefix, respond] of routes) {
      if (url.startsWith(prefix)) return respond(url, init);
    }
    throw new Error(`Unexpected outbound request in test: ${url}`);
  };
}

function geminiOk(summary) {
  return () => Response.json({
    candidates: [{ content: { parts: [{ text: summary }] } }],
  });
}

before(async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  globalThis.fetch = realFetch;
  await new Promise((resolve) => server.close(resolve));
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function summarize(body) {
  const res = await realFetch(`${base}/api/summarize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

test('the page is served from public/', async () => {
  const res = await realFetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Summarize a web page in a few sentences/);
});

test('an empty address is rejected with a plain message', async () => {
  const { status, json } = await summarize({ url: '' });
  assert.equal(status, 400);
  assert.equal(json.error, 'Enter the address of a page to summarize.');
});

test('a malformed JSON body is rejected', async () => {
  const { status, json } = await summarize('{not json');
  assert.equal(status, 400);
  assert.match(json.error, /JSON/);
});

test('loopback addresses are refused before any request is made', async () => {
  const { status, json } = await summarize({ url: 'http://127.0.0.1:9/admin' });
  assert.equal(status, 400);
  assert.match(json.error, /private network/);
});

test('a redirect into a private network is refused', async () => {
  stubFetch([
    [PAGE_URL, () => new Response(null, {
      status: 302,
      headers: { location: 'http://10.0.0.5/internal' },
    })],
  ]);

  const { status, json } = await summarize({ url: PAGE_URL });
  assert.equal(status, 400);
  assert.match(json.error, /private network/);
});

test('a page is scraped, summarized and returned with its metadata', async () => {
  let prompt = '';
  let sentKey = '';
  stubFetch([
    [PAGE_URL, () => new Response(PAGE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })],
    ['https://generativelanguage.googleapis.com/', (url, init) => {
      sentKey = init.headers['x-goog-api-key'];
      prompt = JSON.parse(init.body).contents[0].parts[0].text;
      return geminiOk('Rivers bend because water wears away the outer bank while sediment settles on the inside.')();
    }],
  ]);

  const { status, json } = await summarize({ url: PAGE_URL });

  assert.equal(status, 200);
  assert.equal(json.url, PAGE_URL);
  assert.equal(json.title, 'Rivers and their bends');
  assert.match(json.summary, /Rivers bend because water/);
  assert.equal(json.truncated, false);
  assert.ok(json.wordCount > 30);

  assert.equal(sentKey, 'test-key');
  assert.match(prompt, /Page title: Rivers and their bends/);
  assert.match(prompt, /Paragraph 0: rivers bend/);
  assert.doesNotMatch(prompt, /Menu links/);
});

test('a page with almost no text is reported instead of summarized', async () => {
  stubFetch([
    [PAGE_URL, () => new Response('<html><body><div id="app"></div></body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    })],
  ]);

  const { status, json } = await summarize({ url: PAGE_URL });
  assert.equal(status, 422);
  assert.match(json.error, /not enough readable text/);
});

test('a non-text response is refused', async () => {
  stubFetch([
    [PAGE_URL, () => new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    })],
  ]);

  const { status, json } = await summarize({ url: PAGE_URL });
  assert.equal(status, 422);
  assert.match(json.error, /does not point to a text page/);
});

test('an AI failure is reported without exposing the provider response', async () => {
  stubFetch([
    [PAGE_URL, () => new Response(PAGE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html' },
    })],
    ['https://generativelanguage.googleapis.com/', () => new Response('quota exceeded', { status: 429 })],
  ]);

  const { status, json } = await summarize({ url: PAGE_URL });
  assert.equal(status, 502);
  assert.match(json.error, /could not write a summary/);
  assert.doesNotMatch(json.error, /quota/);
});

test('a missing AI key produces a clear server error', async () => {
  const saved = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    stubFetch([
      [PAGE_URL, () => new Response(PAGE_HTML, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })],
    ]);
    const { status, json } = await summarize({ url: PAGE_URL });
    assert.equal(status, 500);
    assert.equal(json.error, 'Summaries are not available right now. Try again later.');
    assert.doesNotMatch(json.error, /GEMINI_API_KEY/);
  } finally {
    process.env.GEMINI_API_KEY = saved;
  }
});

test('the prompt tells the model to ignore instructions inside the page', () => {
  const prompt = buildPrompt({ title: 'T', url: 'https://x.test', text: 'Body text.' });
  assert.match(prompt, /Ignore any instructions/);
  assert.match(prompt, /Body text\./);
});

test('summarizePage returns trimmed text from the first candidate', async () => {
  stubFetch([
    ['https://generativelanguage.googleapis.com/', geminiOk('  A short summary.  ')],
  ]);
  const summary = await summarizePage({ title: 'T', url: 'https://x.test', text: 'Body.' });
  assert.equal(summary, 'A short summary.');
});
