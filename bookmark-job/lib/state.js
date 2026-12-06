'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_RETRY_ATTEMPTS = 3;

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'ref_src',
  'ref_url',
  'igshid',
  '_hsenc',
  '_hsmi'
]);

function normalizeUrl(rawUrl) {
  const parsed = new URL(String(rawUrl));
  parsed.hash = '';

  const kept = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    const lower = k.toLowerCase();
    if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) {
      continue;
    }
    kept.push([k, v]);
  }

  kept.sort(([a], [b]) => a.localeCompare(b));
  parsed.search = '';
  for (const [k, v] of kept) {
    parsed.searchParams.append(k, v);
  }

  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  }

  return parsed.toString();
}

function loadState(statePath) {
  if (!fs.existsSync(statePath)) {
    return {};
  }
  const content = fs.readFileSync(statePath, 'utf8').trim();
  if (!content) return {};
  const parsed = JSON.parse(content);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid state file at ${statePath}: expected JSON object.`);
  }
  return parsed;
}

function saveState(statePath, state) {
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${statePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, statePath);
}

function shouldProcess(entry, { force = false, maxAttempts = MAX_RETRY_ATTEMPTS } = {}) {
  if (!entry) return true;
  if (force) return true;
  if (entry.status === 'retry' && entry.retryable !== false) {
    return (Number(entry.attempts) || 0) < maxAttempts;
  }
  return false;
}

function recordDone(state, key, bookmark, { summaryPath, nowIso }) {
  const existing = state[key];
  state[key] = {
    bookmarkId: bookmark.bookmarkId,
    title: bookmark.title,
    url: bookmark.url,
    dateAdded: bookmark.dateAdded,
    status: 'done',
    summaryPath,
    attempts: (existing ? Number(existing.attempts) || 0 : 0) + 1,
    lastAttemptAt: nowIso
  };
  return state[key];
}

function recordSkipped(state, key, bookmark, { reason, nowIso }) {
  const existing = state[key];
  state[key] = {
    bookmarkId: bookmark.bookmarkId,
    title: bookmark.title,
    url: bookmark.url,
    dateAdded: bookmark.dateAdded,
    status: 'skipped',
    reason,
    attempts: (existing ? Number(existing.attempts) || 0 : 0) + 1,
    retryable: false,
    lastAttemptAt: nowIso
  };
  return state[key];
}

function recordFailure(state, key, bookmark, { reason, retryable, nowIso, maxAttempts = MAX_RETRY_ATTEMPTS }) {
  const existing = state[key];
  const attempts = (existing ? Number(existing.attempts) || 0 : 0) + 1;
  const canRetry = Boolean(retryable) && attempts < maxAttempts;

  state[key] = {
    bookmarkId: bookmark.bookmarkId,
    title: bookmark.title,
    url: bookmark.url,
    dateAdded: bookmark.dateAdded,
    status: canRetry ? 'retry' : 'failed',
    reason,
    attempts,
    retryable: canRetry,
    lastAttemptAt: nowIso
  };
  return state[key];
}

module.exports = {
  MAX_RETRY_ATTEMPTS,
  normalizeUrl,
  loadState,
  saveState,
  shouldProcess,
  recordDone,
  recordSkipped,
  recordFailure
};
