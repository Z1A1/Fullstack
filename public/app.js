const form = document.getElementById('form');
const input = document.getElementById('url');
const submit = document.getElementById('submit');
const status = document.getElementById('status');
const errorEl = document.getElementById('error');
const result = document.getElementById('result');
const hostEl = document.getElementById('host');
const wordsEl = document.getElementById('words');
const noteEl = document.getElementById('note');
const titleEl = document.getElementById('result-title');
const summaryEl = document.getElementById('summary');
const sourceEl = document.getElementById('source');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  setError('');
  result.hidden = true;
  setLoading(true);

  try {
    const response = await fetch('/api/summarize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: input.value }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || 'Something went wrong. Try again.');
    }
    showResult(data);
  } catch (err) {
    const message = err instanceof TypeError
      ? 'Could not reach the server. Check your connection and try again.'
      : err.message;
    setError(message);
  } finally {
    setLoading(false);
  }
});

function setLoading(isLoading) {
  submit.disabled = isLoading;
  status.hidden = !isLoading;
}

function setError(message) {
  errorEl.textContent = message;
  errorEl.hidden = !message;
}

function showResult(data) {
  const url = typeof data.url === 'string' && /^https?:\/\//.test(data.url) ? data.url : '';

  hostEl.textContent = url ? new URL(url).hostname.replace(/^www\./, '') : '';
  wordsEl.textContent = `${Number(data.wordCount).toLocaleString('en-US')} words`;
  noteEl.textContent = data.truncated ? 'Opening part summarized' : '';
  noteEl.hidden = !data.truncated;
  titleEl.textContent = data.title;

  const paragraphs = String(data.summary)
    .split(/\n\s*\n/)
    .map((text) => text.trim())
    .filter(Boolean)
    .map((text) => {
      const p = document.createElement('p');
      p.textContent = text;
      return p;
    });
  summaryEl.replaceChildren(...paragraphs);

  if (url) {
    sourceEl.href = url;
  } else {
    sourceEl.removeAttribute('href');
  }

  result.hidden = false;
  if (window.matchMedia('(max-width: 640px)').matches) {
    result.scrollIntoView({ block: 'start' });
  }
}
