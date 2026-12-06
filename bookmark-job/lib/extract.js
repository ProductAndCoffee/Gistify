'use strict';

const { parseHTML } = require('linkedom');
const { Readability } = require('@mozilla/readability');

const FETCH_TIMEOUT_MS = 20000;
const MIN_WORD_COUNT = 200;
const BOILERPLATE_CHECK_MAX_WORDS = 450;

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0';

const TITLE_BLOCK_PATTERNS = [
  /^just a moment\.{0,3}$/i,
  /attention required!\s*\|\s*cloudflare/i,
  /^access denied$/i,
  /^403 forbidden$/i,
  /^verify you are human/i
];

const BODY_BLOCK_PATTERNS = [
  /just a moment\.{3}/i,
  /checking your browser before accessing/i,
  /please enable javascript/i,
  /enable javascript and cookies to continue/i,
  /sign in to continue/i,
  /log in to continue reading/i,
  /subscribe to continue reading/i,
  /verify you are human/i,
  /access to this page has been denied/i
];

function countWords(text) {
  return String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function detectBlockBoilerplate(title, text, wordCount) {
  const cleanTitle = String(title || '').trim();
  for (const pattern of TITLE_BLOCK_PATTERNS) {
    if (pattern.test(cleanTitle)) {
      return `Blocked / bot challenge (${cleanTitle})`;
    }
  }

  if (wordCount <= BOILERPLATE_CHECK_MAX_WORDS) {
    const sample = String(text || '').slice(0, 3000);
    for (const pattern of BODY_BLOCK_PATTERNS) {
      if (pattern.test(sample)) {
        return 'Blocked / login or paywall boilerplate';
      }
    }
  }

  return null;
}

function parseHtmlWithReadability(html, fallbackTitle = '') {
  const { document } = parseHTML(html);
  const pageTitle = (document && document.title ? String(document.title).trim() : '') || fallbackTitle;
  const reader = new Readability(document);
  const article = reader.parse();

  if (!article || !article.textContent) {
    const bodyText = document && document.body ? String(document.body.textContent || '') : '';
    const bodyWords = countWords(bodyText);
    const blockReason = detectBlockBoilerplate(pageTitle, bodyText, bodyWords);
    return {
      ok: false,
      status: 'failed',
      retryable: false,
      reason: blockReason || 'Readability could not extract article content'
    };
  }

  const textContent = String(article.textContent).replace(/\s+\n/g, '\n').trim();
  const title = String(article.title || pageTitle || 'Untitled').trim();
  const wordCount = countWords(textContent);

  const blockReason = detectBlockBoilerplate(title, textContent, wordCount);
  if (blockReason) {
    return {
      ok: false,
      status: 'failed',
      retryable: false,
      reason: blockReason
    };
  }

  if (wordCount < MIN_WORD_COUNT) {
    return {
      ok: false,
      status: 'failed',
      retryable: false,
      reason: `Content too short (${wordCount} words) / likely paywall or JS-only`
    };
  }

  return {
    ok: true,
    tier: 'tier1',
    title,
    textContent,
    wordCount
  };
}

function shouldTryFallback(tier1Result) {
  if (!tier1Result || tier1Result.ok) return false;
  if (tier1Result.status === 'skipped') return false;
  const reason = String(tier1Result.reason || '');
  if (/^HTTP (404|410)\b/.test(reason)) return false;
  return true;
}

async function extractWithJina(url, { fetchImpl = globalThis.fetch, timeoutMs = FETCH_TIMEOUT_MS, fallbackTitle = '' } = {}) {
  const readerUrl = `https://r.jina.ai/${url}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetchImpl(readerUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'Accept': 'text/plain',
        'User-Agent': USER_AGENT
      }
    });
  } catch (err) {
    return {
      ok: false,
      status: 'failed',
      retryable: false,
      reason: `Tier 2 (jina) fetch failed: ${err && err.message ? err.message : 'error'}`
    };
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    return {
      ok: false,
      status: 'failed',
      retryable: false,
      reason: `Tier 2 (jina) HTTP ${response.status}`
    };
  }

  const rawText = (await response.text().catch(() => '')).trim();
  const titleMatch = rawText.match(/^Title:\s*(.+)$/m);
  const title = (titleMatch && titleMatch[1] ? titleMatch[1].trim() : '') || fallbackTitle || 'Untitled';

  const bodyMarker = rawText.indexOf('Markdown Content:');
  const textContent = (bodyMarker >= 0
    ? rawText.slice(bodyMarker + 'Markdown Content:'.length)
    : rawText
  ).trim();

  const wordCount = countWords(textContent);
  const blockReason = detectBlockBoilerplate(title, textContent, wordCount);
  if (blockReason) {
    return { ok: false, status: 'failed', retryable: false, reason: blockReason };
  }
  if (wordCount < MIN_WORD_COUNT) {
    return {
      ok: false,
      status: 'failed',
      retryable: false,
      reason: `Tier 2 (jina) content too short (${wordCount} words)`
    };
  }

  return {
    ok: true,
    tier: 'tier2-jina',
    title,
    textContent,
    wordCount
  };
}

async function extractArticle(url, {
  fetchImpl = globalThis.fetch,
  timeoutMs = FETCH_TIMEOUT_MS,
  fallbackTitle = '',
  fallbackReader = 'none'
} = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let tier1;
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      tier1 = {
        ok: false,
        status: 'retry',
        retryable: true,
        reason: `Request timeout (${Math.round(timeoutMs / 1000)}s)`
      };
    } else {
      tier1 = {
        ok: false,
        status: 'retry',
        retryable: true,
        reason: `Network error: ${err && err.message ? err.message : 'fetch failed'}`
      };
    }
  } finally {
    clearTimeout(timer);
  }

  if (!tier1) {
    if (!response.ok) {
      const status = response.status;
      const statusText = response.statusText ? ` ${response.statusText}` : '';
      const isTransient = status === 429 || status >= 500;
      tier1 = {
        ok: false,
        status: isTransient ? 'retry' : 'failed',
        retryable: isTransient,
        reason: `HTTP ${status}${statusText}`
      };
    } else {
      const contentType = (response.headers && response.headers.get('content-type')) || '';
      const mime = contentType.split(';')[0].trim().toLowerCase();
      if (mime && mime !== 'text/html' && mime !== 'application/xhtml+xml') {
        tier1 = {
          ok: false,
          status: 'skipped',
          retryable: false,
          reason: `Non-HTML (${mime})`
        };
      } else {
        try {
          const html = await response.text();
          tier1 = parseHtmlWithReadability(html, fallbackTitle);
        } catch (err) {
          tier1 = {
            ok: false,
            status: 'retry',
            retryable: true,
            reason: `Failed to read response body: ${err && err.message ? err.message : 'read error'}`
          };
        }
      }
    }
  }

  if (tier1.ok) {
    return tier1;
  }

  const readerMode = String(fallbackReader || 'none').trim().toLowerCase();
  if ((readerMode === 'jina' || readerMode === 'r.jina.ai') && shouldTryFallback(tier1)) {
    const tier2 = await extractWithJina(url, { fetchImpl, timeoutMs, fallbackTitle });
    if (tier2.ok) {
      return tier2;
    }
  }

  return tier1;
}

module.exports = {
  FETCH_TIMEOUT_MS,
  MIN_WORD_COUNT,
  countWords,
  detectBlockBoilerplate,
  parseHtmlWithReadability,
  shouldTryFallback,
  extractWithJina,
  extractArticle
};
