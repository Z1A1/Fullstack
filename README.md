# Skim: AI web scraper and summarizer

Paste the address of a public web page, and Skim reads its text and returns a short AI summary.

- **Frontend:** plain HTML, CSS and JavaScript in `public/`, served by the backend.
- **Backend:** Node.js with Express. `POST /api/summarize` fetches the page, extracts the main text with Cheerio, and asks the Google Gemini API for a summary.
- **AI:** Google Gemini API, free tier. No paid keys are needed.

## Project layout

```
server.js          Express server: serves the frontend and the /api/summarize endpoint
lib/scrape.js      URL checks, safe page fetching, text extraction
lib/summarize.js   Gemini request and prompt
public/            The page: index.html, styles.css, app.js
test/              Tests (node:test)
.env.example       Template for your environment variables
```

## Run it locally

You need Node.js 18.18 or newer (Node 20 or 22 recommended) and npm.

1. Get a free Gemini API key at <https://aistudio.google.com/app/apikey>.
2. Install the dependencies:

   ```bash
   npm install
   ```

3. Create your `.env` file from the template:

   ```bash
   cp .env.example .env
   ```

   Open `.env` in the project root, next to `server.js`, and replace `your-gemini-api-key-here` with your key:

   ```
   GEMINI_API_KEY=your-real-key
   ```

4. Start the app:

   ```bash
   npm start
   ```

5. Open <http://localhost:3000> in your browser, paste a page address, and press **Summarize**.

To restart automatically when you change code, run `npm run dev` instead of `npm start`.

### Frontend and backend

Both run in one process. When you open <http://localhost:3000>, the server sends the page in `public/`. The form posts the address to `/api/summarize` on the same server, and the summary comes back as JSON and is shown on the page. You do not need a second terminal or a second server.

### Run the tests

```bash
npm test
```

The tests stub outgoing requests, so they run without internet access and without a real key.

## Environment variables

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Yes | none | Your Gemini API key. Summaries fail with a clear message until it is set. |
| `GEMINI_MODEL` | No | `gemini-2.5-flash` | The Gemini model to use. Change it if Google retires that model. |
| `PORT` | No | `3000` | The port the server listens on. |

Put these in `.env` for local runs. On a host such as Render, add them in the service's environment settings instead.

## Deploy on Render

1. Push this repository to GitHub.
2. In Render, choose **New** > **Web Service** and connect the repository.
3. Use these settings:
   - **Build command:** `npm install`
   - **Start command:** `npm start`
4. Under **Environment**, add `GEMINI_API_KEY` with your key.
5. Deploy, then open the URL Render gives you.

## How it works

1. The address is checked. Only `http` and `https` are accepted, and a bare domain is treated as `https://`.
2. The server resolves the host and refuses any address on a private or internal network, including redirects. This stops the app from being used to read internal services.
3. The page is fetched with a 10 second timeout and a 2 MB size limit. Redirects are followed by hand, so every hop is checked.
4. Cheerio removes scripts, styles, navigation, footers and forms, then keeps the text of the main article or page body.
5. The first 12,000 characters are sent to Gemini with instructions to summarize only what the page says.
6. The title, summary and word count go back to the page.

## Limits

- Only the HTML in the first response is read. Pages that need a login, or that build their text with JavaScript, may come back with too little text.
- Summaries cover up to 12,000 characters. Longer pages are marked as partly summarized.
- There is no rate limiting yet. Everyone who uses a deployed copy shares the same free Gemini quota.
