'use strict';

const { GITHUB_INDEX_PATH } = require('../../config/providers.js');
const { acquireLock, bookmarkJobLockPath } = require('./runtime.js');
const GistifyMarkdown = require('../../lib/markdown.js');
const {
  MAX_RETRY_ATTEMPTS,
  normalizeUrl,
  loadState,
  saveState,
  recordDone,
  recordSkipped,
  recordFailure
} = require('./state.js');
const { extractArticle } = require('./extract.js');
const { summarizeArticle } = require('./summarize.js');
const {
  MISSED_FILENAME,
  writeSummaryFile,
  appendIndexRow,
  writeMissedFile,
  gitPullRebase,
  gitCommitAndPush
} = require('./repo.js');

function acquireCommandLock(statePath) {
  const lockPath = bookmarkJobLockPath(statePath);
  const lock = acquireLock(lockPath);
  if (!lock.acquired) {
    throw new Error(`Another gistify-job operation is already in progress (${lockPath}).`);
  }
  return lock;
}

function runDismissCommand({ config, url, deps = {} }) {
  const lock = acquireCommandLock(config.statePath);
  try {
    const gitCommitPushFn = deps.gitCommitAndPush || gitCommitAndPush;
    const nowIso = (deps.now ? deps.now() : new Date()).toISOString();
    const key = normalizeUrl(url);
    const state = loadState(config.statePath);
    const existing = state[key];

    state[key] = {
      bookmarkId: existing ? existing.bookmarkId : null,
      title: (existing && existing.title) || url,
      url: (existing && existing.url) || url,
      dateAdded: (existing && existing.dateAdded) || nowIso,
      status: 'dismissed',
      reason: 'Dismissed by user',
      attempts: existing ? Number(existing.attempts) || 0 : 0,
      retryable: false,
      lastAttemptAt: nowIso
    };

    saveState(config.statePath, state);
    writeMissedFile(config.repoPath, state, MAX_RETRY_ATTEMPTS);
    const gitRes = gitCommitPushFn(config.repoPath, 'chore: dismiss missed bookmark', [MISSED_FILENAME]);

    return {
      ok: true,
      key,
      existed: Boolean(existing),
      gitStatus: gitRes.note
    };
  } finally {
    lock.release();
  }
}

async function runRetryCommand({ config, url, deps = {} }) {
  const lock = acquireCommandLock(config.statePath);
  try {
    const fetchImpl = deps.fetchImpl || globalThis.fetch;
    const extractFn = deps.extractArticle || extractArticle;
    const summarizeFn = deps.summarizeArticle || summarizeArticle;
    const gitPullFn = deps.gitPullRebase || gitPullRebase;
    const gitCommitPushFn = deps.gitCommitAndPush || gitCommitAndPush;
    const nowIso = (deps.now ? deps.now() : new Date()).toISOString();

    const key = normalizeUrl(url);
    const state = loadState(config.statePath);
    const existing = state[key];

    const item = {
      bookmarkId: existing ? existing.bookmarkId : null,
      title: (existing && existing.title) || url,
      url: (existing && existing.url) || url,
      dateAdded: (existing && existing.dateAdded) || nowIso
    };

    gitPullFn(config.repoPath);

    const extracted = await extractFn(item.url, {
      fetchImpl,
      fallbackTitle: item.title,
      fallbackReader: config.fallbackReader
    });

    if (!extracted.ok) {
      if (extracted.status === 'skipped') {
        recordSkipped(state, key, item, { reason: extracted.reason, nowIso });
      } else {
        recordFailure(state, key, item, {
          reason: extracted.reason,
          retryable: extracted.retryable,
          nowIso,
          maxAttempts: MAX_RETRY_ATTEMPTS
        });
      }
      saveState(config.statePath, state);
      writeMissedFile(config.repoPath, state, MAX_RETRY_ATTEMPTS);
      const gitRes = gitCommitPushFn(config.repoPath, 'chore: update MISSED.md (retry failed)', [MISSED_FILENAME]);
      return { ok: false, key, reason: extracted.reason, gitStatus: gitRes.note };
    }

    const { summary, providerModel } = await summarizeFn({
      textContent: extracted.textContent,
      fallbackTitle: extracted.title || item.title,
      providerKey: config.provider,
      model: config.model,
      apiKey: config.apiKey,
      topics: config.topics,
      fetchImpl
    });

    const date = item.dateAdded.slice(0, 10) || nowIso.slice(0, 10);
    const mdContent = GistifyMarkdown.generateMarkdown(summary, {
      url: item.url,
      date,
      providerModel
    });

    const saved = writeSummaryFile({
      repoPath: config.repoPath,
      basePath: config.basePath,
      topic: summary.topic,
      date,
      slug: summary.title || item.title,
      content: mdContent
    });

    const indexRow = GistifyMarkdown.buildIndexRow({
      date,
      topic: summary.topic,
      title: summary.title,
      tags: summary.tags,
      gist: summary.gist,
      filePath: saved.relPath
    });
    appendIndexRow({ repoPath: config.repoPath, row: indexRow });

    recordDone(state, key, item, { summaryPath: saved.relPath, nowIso });
    saveState(config.statePath, state);
    writeMissedFile(config.repoPath, state, MAX_RETRY_ATTEMPTS);

    const gitRes = gitCommitPushFn(
      config.repoPath,
      'chore: summarize 1 retried bookmark',
      [saved.relPath, GITHUB_INDEX_PATH, MISSED_FILENAME]
    );
    return {
      ok: true,
      key,
      summaryPath: saved.relPath,
      tier: extracted.tier,
      gitStatus: gitRes.note
    };
  } finally {
    lock.release();
  }
}

module.exports = {
  runDismissCommand,
  runRetryCommand
};
