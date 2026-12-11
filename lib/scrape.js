import dns from 'node:dns/promises';
import net from 'node:net';
import * as cheerio from 'cheerio';

export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_TEXT_CHARS = 12000;
const MAX_REDIRECTS = 5;
const MAX_URL_LENGTH = 2048;
const FETCH_TIMEOUT_MS = 10_000;
const MIN_USABLE_TEXT_CHARS = 400;

// Elements that never hold the readable part of a page.
const REMOVE_SELECTOR = [
  'script', 'style', 'noscript', 'template', 'svg', 'iframe', 'canvas', 'form',
  'nav', 'footer', 'aside',
  '[role="navigation"]', '[role="contentinfo"]', '[role="complementary"]',
].join(', ');

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template']);
const CONTAINER_TAGS = new Set(['div', 'section', 'ul', 'ol', 'dl', 'table']);
const LINK_HEAVY_RATIO = 0.5;
const BLOCK_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre', 'tr',
  'dt', 'dd', 'figcaption', 'section', 'article', 'div', 'ul', 'ol', 'table',
  'br', 'hr',
]);

export class ScrapeError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ScrapeError';
    this.status = status;
  }
}

const BLOCKED_MESSAGE = 'That address points to a private network, so it cannot be read.';

// Turns what a person typed into a URL we are willing to fetch.
export function parseUrl(input) {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new ScrapeError('Enter the address of a page to summarize.');
  }
  let raw = input.trim();
  if (raw.length > MAX_URL_LENGTH) {
    throw new ScrapeError('That address is too long.');
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    raw = `https://${raw}`;
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ScrapeError('That does not look like a web address.');
  }
  assertHttp(url);
  if (url.username || url.password) {
    throw new ScrapeError('Addresses with a username or password are not supported.');
  }
  return url;
}

function assertHttp(url) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ScrapeError('Only http and https addresses can be summarized.');
  }
}

function isPrivateIPv4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

// True for loopback, private, link-local and reserved addresses.
export function isPrivateAddress(address) {
  const ip = address.toLowerCase();
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);

  if (net.isIPv6(ip)) {
    const dotted = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (dotted) return isPrivateIPv4(dotted[1]);
    const hex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) {
      const high = parseInt(hex[1], 16);
      const low = parseInt(hex[2], 16);
      return isPrivateIPv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    }
    return ip === '::' || ip === '::1' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip);
  }

  // Not an address we understand: refuse rather than guess.
  return true;
}

// Refuses hosts that resolve to private networks, so the server cannot be
// used to read internal services.
export async function assertPublicHost(hostname) {
  const host = hostname.replace(/^\[(.*)\]$/, '$1');

  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new ScrapeError(BLOCKED_MESSAGE, 400);
    return;
  }

  let records;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new ScrapeError('Could not find that site. Check the address.', 400);
  }
  if (records.some((record) => isPrivateAddress(record.address))) {
    throw new ScrapeError(BLOCKED_MESSAGE, 400);
  }
}

async function readBody(res, contentType) {
  if (!res.body) return '';

  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new ScrapeError('That page is too large to summarize.', 422);
    }
    chunks.push(value);
  }

  const bytes = Buffer.concat(chunks);
  const charset = /charset=["']?([^;"'\s]+)/i.exec(contentType)?.[1] || 'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

// Fetches a page, following redirects by hand so every hop is checked.
export async function fetchPage(startUrl) {
  let current = startUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    assertHttp(current);
    await assertPublicHost(current.hostname);

    let res;
    try {
      res = await fetch(current, {
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; SkimSummary/1.0)',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
        },
      });
    } catch (err) {
      if (err.name === 'TimeoutError') {
        throw new ScrapeError('The page took too long to respond.', 504);
      }
      throw new ScrapeError('Could not reach that page. Check the address and try again.', 502);
    }

    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel().catch(() => {});
      current = new URL(location, current);
      continue;
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new ScrapeError(`The page answered with an error (${res.status}).`, 502);
    }

    const contentType = res.headers.get('content-type') || '';
    if (!/text\/html|application\/xhtml\+xml|text\/plain/i.test(contentType)) {
      await res.body?.cancel().catch(() => {});
      throw new ScrapeError('That address does not point to a text page.', 422);
    }

    return {
      url: current,
      body: await readBody(res, contentType),
    };
  }

  throw new ScrapeError('That page redirects too many times.', 502);
}

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

// Counts characters of text and of link text under each node, cached so the
// walk stays linear.
function linkStats(node, cache) {
  if (cache.has(node)) return cache.get(node);

  let text = 0;
  let links = 0;
  if (node.type === 'text') {
    text = node.data.replace(/\s+/g, ' ').length;
  } else if ((node.type === 'tag' || node.type === 'root') && !SKIP_TAGS.has(node.name)) {
    for (const child of node.children ?? []) {
      const childStats = linkStats(child, cache);
      text += childStats.text;
      links += childStats.links;
    }
    if (node.name === 'a') links = text;
  }

  const stats = { text, links };
  cache.set(node, stats);
  return stats;
}

// Walks the element tree and returns one paragraph per block, skipping
// anything that is code or markup rather than reading text.
function blocksToText(root) {
  const parts = [];
  const stats = new Map();

  const walk = (node) => {
    if (node.type === 'text') {
      parts.push(node.data.replace(/\s+/g, ' '));
      return;
    }
    if (node.type !== 'tag' && node.type !== 'root') return;
    if (SKIP_TAGS.has(node.name)) return;

    // Lists and boxes that are mostly links are menus and related-article
    // blocks, not prose.
    if (CONTAINER_TAGS.has(node.name)) {
      const { text, links } = linkStats(node, stats);
      if (text > 0 && links / text > LINK_HEAVY_RATIO) return;
    }

    const isBlock = BLOCK_TAGS.has(node.name);
    if (isBlock) parts.push('\n');
    for (const child of node.children ?? []) walk(child);
    if (isBlock) parts.push('\n');
  };

  walk(root);

  return parts
    .join('')
    .split('\n')
    .map(cleanText)
    .filter(Boolean)
    .join('\n\n');
}

// Cuts text at a paragraph break near the limit when one exists.
export function truncateText(text, limit = MAX_TEXT_CHARS) {
  if (text.length <= limit) return { text, truncated: false };
  const cut = text.slice(0, limit);
  const lastBreak = cut.lastIndexOf('\n\n');
  const kept = lastBreak > limit * 0.5 ? cut.slice(0, lastBreak) : cut;
  return { text: kept.trimEnd(), truncated: true };
}

// Pulls the title and main readable text out of an HTML document.
export function extractPage(html, pageUrl) {
  const $ = cheerio.load(html);

  const title =
    cleanText($('title').first().text()) ||
    cleanText($('meta[property="og:title"]').attr('content')) ||
    pageUrl.hostname;

  $(REMOVE_SELECTOR).remove();

  const regions = [
    $('article').first(),
    $('main').first(),
    $('[role="main"]').first(),
  ];

  let text = '';
  for (const region of regions) {
    if (!region.length) continue;
    const candidate = blocksToText(region.get(0));
    if (candidate.length >= MIN_USABLE_TEXT_CHARS) {
      text = candidate;
      break;
    }
  }
  if (!text) {
    text = blocksToText($.root().get(0));
  }

  const wordCount = text.split(/\s+/).filter(Boolean).length;
  const { text: excerpt, truncated } = truncateText(text);

  return { title, text, excerpt, wordCount, truncated };
}
