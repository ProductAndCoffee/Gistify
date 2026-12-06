'use strict';

const { GITHUB_INDEX_PATH, PROVIDERS } = require('../../config/providers.js');
const GistifyMarkdown = require('../../lib/markdown.js');
const { resolveTimeWindow } = require('./cli-args.js');
const { queryBookmarks } = require('./bookmarks.js');
const {
  MAX_RETRY_ATTEMPTS,
  normalizeUrl,
  loadState,
  saveState,
  shouldProcess,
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
  gitCommitAndPush,
  gitRetryPush
} = require('./repo.js');
const { createRunLogger } = require('./logger.js');
const {
  bookmarkJobLockPath,
  acquireLock,
  checkConnectivity,
  formatNotificationMessage,
  sendMacNotification
} = require('./runtime.js');

async function runBookmarkJob({
  config,
  cliArgs,
  shouldStop = () => false,
  onProgress = () => {},
  onLog,
  runId,
  windowReferenceTime,
  deps = {}
}) {
  const now = deps.now ? deps.now() : new Date();
  const startMs = Date.now();
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const extractFn = deps.extractArticle || extractArticle;
  const summarizeFn = deps.summarizeArticle || summarizeArticle;
  const gitPullFn = deps.gitPullRebase || gitPullRebase;
  const gitCommitPushFn = deps.gitCommitAndPush || gitCommitAndPush;
  const gitRetryPushFn = deps.gitRetryPush || gitRetryPush;
  const checkConnectivityFn = deps.checkConnectivity || checkConnectivity;
  const notifyFn = deps.sendMacNotification || sendMacNotification;
  const echo = deps.echo !== undefined ? deps.echo : true;

  const bookmarkFolder = cliArgs.folder !== undefined ? cliArgs.folder : config.bookmarkFolder;
  const window = resolveTimeWindow(cliArgs, config.lookbackDays, windowReferenceTime ?? now);
  const scopeLabel = bookmarkFolder ? `folder "${bookmarkFolder}"` : 'all folders';

  const logger = createRunLogger({
    logDir: config.logDir,
    retentionDays: config.logRetentionDays,
    echo,
    now,
    secret: config.apiKey,
    onLog,
    runId
  });

  logger.write(`=== Gistify Bookmark Job ===`);
  logger.write(`Started: ${now.toISOString()} | Trigger: ${cliArgs.trigger || 'manual'}${cliArgs.dryRun ? ' (DRY RUN)' : ''}`);
  logger.write(`Window: ${window.label} | Scope: ${scopeLabel}`);

  const stats = {
    scanned: 0,
    saved: 0,
    skipped: 0,
    retrying: 0,
    failed: 0,
    newMisses: 0,
    gitStatus: 'skipped'
  };

  let lock = null;
  if (!cliArgs.dryRun) {
    const lockPath = bookmarkJobLockPath(config.statePath);
    lock = acquireLock(lockPath, { nowMs: now.getTime() });
    if (!lock.acquired) {
      logger.write(`[LOCKED] Another gistify-job run is already in progress (${lockPath}). Exiting.`);
      const logInfo = logger.flush();
      return { stats, skippedLocked: true, logPath: logInfo.logPath };
    }
  }

  try {
    if (!cliArgs.dryRun) {
      const providerInfo = PROVIDERS[config.provider];
      const hostToCheck = providerInfo ? new URL(providerInfo.endpoint).hostname : 'api.openai.com';
      const online = await checkConnectivityFn(hostToCheck);
      if (!online) {
        logger.write(`[OFFLINE] Network unavailable (could not resolve ${hostToCheck}). Skipping run.`);
        const logInfo = logger.flush();
        return { stats, offline: true, logPath: logInfo.logPath };
      }
    }
    onProgress({ phase: 'Reading Firefox bookmarks', processed: 0, total: 0 });
    const queryResult = queryBookmarks({
      profilePath: config.firefoxProfilePath,
      bookmarkFolder,
      sinceMs: window.sinceMs,
      untilMs: window.untilMs,
      ignoreDomains: config.ignoreDomains
    });

    if (bookmarkFolder && !queryResult.folderFound) {
      logger.write(`[WARN] Bookmark folder "${bookmarkFolder}" was not found in places.sqlite.`);
    }

    const state = loadState(config.statePath);
    const candidates = [];

    for (const bm of queryResult.bookmarks) {
      stats.scanned += 1;
      const key = normalizeUrl(bm.url);
      const existing = state[key];
      if (!shouldProcess(existing, { force: cliArgs.force })) {
        stats.skipped += 1;
        logger.write(`[SKIPPED] ${bm.url} (state: ${existing.status})`);
        continue;
      }
      candidates.push({ ...bm, key });
    }

    for (const ignored of queryResult.ignored) {
      stats.skipped += 1;
      logger.write(`[SKIPPED] ${ignored.url} (${ignored.reason})`);
    }

    if (cliArgs.dryRun) {
      logger.write(`--- Dry Run: ${candidates.length} bookmark(s) would be processed ---`);
      for (const item of candidates) {
        logger.write(`[PENDING] ${item.dateAdded.slice(0, 10)} | ${item.title} | ${item.url}`);
      }
      stats.gitStatus = 'dry-run';
      const durationSec = ((Date.now() - startMs) / 1000).toFixed(1);
      logger.write(
        `Summary: scanned=${stats.scanned} pending=${candidates.length} skipped=${stats.skipped} duration=${durationSec}s`
      );
      const logInfo = logger.flush();
      return { stats, candidates, logPath: logInfo.logPath };
    }

    let stopped = shouldStop();
    if (candidates.length > 0 && !stopped) {
      const pullRes = gitPullFn(config.repoPath);
      if (!pullRes.ok) {
        logger.write(`[WARN] git pull --rebase failed: ${pullRes.note}`);
      }
    }

    let stateChanged = false;
    let fatalProviderError;
    let processed = 0;
    const summaryFiles = [];
    const seenKeysInRun = new Set();

    for (const item of candidates) {
      if (stopped || shouldStop()) {
        stopped = true;
        logger.write('[STOPPED] Saving completed work.');
        break;
      }
      onProgress({
        phase: 'Processing bookmark',
        title: item.title,
        processed,
        total: candidates.length
      });
      processed += 1;
      if (seenKeysInRun.has(item.key)) {
        stats.skipped += 1;
        logger.write(`[SKIPPED] ${item.url} (duplicate in batch)`);
        continue;
      }
      seenKeysInRun.add(item.key);

      const attemptIso = new Date().toISOString();
      const extracted = await extractFn(item.url, {
        fetchImpl,
        fallbackTitle: item.title,
        fallbackReader: config.fallbackReader
      });

      if (!extracted.ok) {
        stateChanged = true;
        if (extracted.status === 'skipped') {
          recordSkipped(state, item.key, item, {
            reason: extracted.reason,
            nowIso: attemptIso
          });
          stats.skipped += 1;
          logger.write(`[SKIPPED] ${item.url} (${extracted.reason})`);
        } else {
          const entry = recordFailure(state, item.key, item, {
            reason: extracted.reason,
            retryable: extracted.retryable,
            nowIso: attemptIso,
            maxAttempts: MAX_RETRY_ATTEMPTS
          });
          if (entry.status === 'retry') {
            stats.retrying += 1;
            logger.write(`[RETRY] ${item.url} (attempt ${entry.attempts}/${MAX_RETRY_ATTEMPTS}: ${extracted.reason})`);
          } else {
            stats.failed += 1;
            stats.newMisses += 1;
            logger.write(`[FAILED] ${item.url} (${extracted.reason})`);
          }
        }
        continue;
      }

      try {
        const { summary, providerModel } = await summarizeFn({
          textContent: extracted.textContent,
          fallbackTitle: extracted.title || item.title,
          providerKey: config.provider,
          model: config.model,
          apiKey: config.apiKey,
          topics: config.topics,
          fetchImpl
        });

        const date = item.dateAdded.slice(0, 10) || new Date().toISOString().slice(0, 10);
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
        summaryFiles.push(saved.relPath);

        recordDone(state, item.key, item, {
          summaryPath: saved.relPath,
          nowIso: attemptIso
        });
        stateChanged = true;
        stats.saved += 1;
        logger.write(`[SAVED] ${item.url} -> ${saved.relPath} (${extracted.tier}, ${extracted.wordCount} words)`);
      } catch (err) {
        if (err && err.fatalProviderError) {
          fatalProviderError = err;
          break;
        }
        const reason = err && err.message ? err.message : 'Summarization failed';
        const retryable = err && err.retryable !== undefined ? Boolean(err.retryable) : true;
        const entry = recordFailure(state, item.key, item, {
          reason,
          retryable,
          nowIso: attemptIso,
          maxAttempts: MAX_RETRY_ATTEMPTS
        });
        stateChanged = true;
        if (entry.status === 'retry') {
          stats.retrying += 1;
          logger.write(`[RETRY] ${item.url} (attempt ${entry.attempts}/${MAX_RETRY_ATTEMPTS}: ${reason})`);
        } else {
          stats.failed += 1;
          stats.newMisses += 1;
          logger.write(`[FAILED] ${item.url} (${reason})`);
        }
      }
    }

    onProgress({ phase: 'Saving results', processed, total: candidates.length });
    if (stateChanged) {
      saveState(config.statePath, state);
      writeMissedFile(config.repoPath, state, MAX_RETRY_ATTEMPTS);

      const parts = [];
      if (stats.saved > 0) parts.push(`${stats.saved} bookmark${stats.saved === 1 ? '' : 's'}`);
      const missCount = stats.failed + stats.retrying;
      const suffix = missCount > 0 ? ` (${missCount} missed)` : '';
      const commitMsg = parts.length > 0
        ? `chore: summarize ${parts.join(', ')}${suffix}`
        : `chore: update MISSED.md (${missCount} missed)`;

      const files = [MISSED_FILENAME, ...summaryFiles];
      if (summaryFiles.length > 0) files.push(GITHUB_INDEX_PATH);
      const gitRes = gitCommitPushFn(config.repoPath, commitMsg, files);
      stats.gitStatus = gitRes.note;
    } else if (!fatalProviderError && !stopped) {
      stats.gitStatus = gitRetryPushFn(config.repoPath).note;
    }

    const durationSec = ((Date.now() - startMs) / 1000).toFixed(1);
    logger.write(
      `Summary: scanned=${stats.scanned} saved=${stats.saved} skipped=${stats.skipped} retrying=${stats.retrying} failed=${stats.failed} git="${stats.gitStatus}" duration=${durationSec}s`
    );

    if (fatalProviderError) throw fatalProviderError;

    if (config.notifyOnActivity && (stats.saved > 0 || stats.newMisses > 0)) {
      const msg = formatNotificationMessage({
        saved: stats.saved,
        newMisses: stats.newMisses
      });
      notifyFn({ title: 'Gistify Job', message: msg });
    }

    const logInfo = logger.flush();
    return { stats, stopped, logPath: logInfo.logPath };
  } catch (err) {
    logger.write(`[ERROR] ${err && err.message ? err.message : String(err)}`);
    const logInfo = logger.flush();
    if (err instanceof Error) err.runResult = { stats, logPath: logInfo.logPath };
    throw err;
  } finally {
    if (lock) {
      lock.release();
    }
  }
}

module.exports = {
  runBookmarkJob
};
