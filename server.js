import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ScrapeError, parseUrl, fetchPage, extractPage } from './lib/scrape.js';
import { summarizePage } from './lib/summarize.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIN_WORDS_TO_SUMMARIZE = 30;

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4kb' }));
  app.use(express.static(path.join(here, 'public')));

  app.post('/api/summarize', async (req, res) => {
    const url = parseUrl(req.body?.url);
    const page = await fetchPage(url);
    const extracted = extractPage(page.body, page.url);

    if (extracted.wordCount < MIN_WORDS_TO_SUMMARIZE) {
      throw new ScrapeError(
        'There is not enough readable text on that page. It may need a login or rely on JavaScript.',
        422,
      );
    }

    const summary = await summarizePage({
      title: extracted.title,
      url: page.url.href,
      text: extracted.excerpt,
    });

    res.set('Cache-Control', 'no-store').json({
      url: page.url.href,
      title: extracted.title,
      summary,
      wordCount: extracted.wordCount,
      truncated: extracted.truncated,
    });
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  // Errors from the handlers above and from the JSON body parser.
  app.use((err, req, res, _next) => {
    if (err instanceof ScrapeError) {
      return res.status(err.status).json({ error: err.message });
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Send the address as JSON with a url field.' });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'That request is too large.' });
    }
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return res.status(504).json({ error: 'The page took too long to load.' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Something went wrong while summarizing. Try again.' });
  });

  return app;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  if (!process.env.GEMINI_API_KEY) {
    console.warn('GEMINI_API_KEY is not set. Summaries will fail until it is added to .env.');
  }
  createApp().listen(port, () => {
    console.log(`Skim is running at http://localhost:${port}`);
  });
}
