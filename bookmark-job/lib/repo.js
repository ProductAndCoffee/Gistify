'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { GITHUB_INDEX_PATH } = require('../../config/providers.js');
const GistifyMarkdown = require('../../lib/markdown.js');
const { MAX_RETRY_ATTEMPTS } = require('./state.js');

const MISSED_FILENAME = 'MISSED.md';

function writeSummaryFile({ repoPath, basePath = 'summaries', topic, date, slug, content }) {
  const cleanBase = GistifyMarkdown.sanitizeBasePath(basePath);
  const cleanTopic = GistifyMarkdown.slugify(topic || 'other');
  const cleanSlug = GistifyMarkdown.slugify(slug || 'article');
  const relDir = path.posix.join(cleanBase, cleanTopic);
  const absDir = path.join(repoPath, ...relDir.split('/'));

  fs.mkdirSync(absDir, { recursive: true });

  let attempt = 1;
  let fileName = `${date}-${cleanSlug}.md`;
  while (fs.existsSync(path.join(absDir, fileName))) {
    attempt += 1;
    fileName = `${date}-${cleanSlug}-${attempt}.md`;
  }

  const relPath = path.posix.join(relDir, fileName);
  const absPath = path.join(absDir, fileName);
  fs.writeFileSync(absPath, content, 'utf8');

  return { relPath, absPath };
}

function appendIndexRow({ repoPath, row }) {
  const indexPath = path.join(repoPath, GITHUB_INDEX_PATH);
  if (!fs.existsSync(indexPath)) {
    const initial = `${GistifyMarkdown.buildIndexHeader()}\n${row}\n`;
    fs.writeFileSync(indexPath, initial, 'utf8');
    return indexPath;
  }

  const existing = fs.readFileSync(indexPath, 'utf8').trimEnd();
  const nextContent = existing
    ? `${existing}\n${row}\n`
    : `${GistifyMarkdown.buildIndexHeader()}\n${row}\n`;
  fs.writeFileSync(indexPath, nextContent, 'utf8');
  return indexPath;
}

function buildMissedMarkdown(state, maxAttempts = MAX_RETRY_ATTEMPTS) {
  const misses = Object.entries(state)
    .map(([key, entry]) => ({ key, ...entry }))
    .filter(e => e.status === 'failed' || e.status === 'retry')
    .sort((a, b) => String(b.dateAdded || '').localeCompare(String(a.dateAdded || '')));

  const lines = [
    '# Missed Bookmarks',
    '',
    'Bookmarks that could not be fetched or summarized automatically.',
    ''
  ];

  if (misses.length === 0) {
    lines.push('No missed bookmarks.');
    return `${lines.join('\n')}\n`;
  }

  lines.push('| Added | Title | URL | Reason | Status |');
  lines.push('| :--- | :--- | :--- | :--- | :--- |');

  for (const item of misses) {
    const added = GistifyMarkdown.sanitizeTableCell(
      String(item.dateAdded || '').slice(0, 10) || '-',
      20
    );
    const title = GistifyMarkdown.sanitizeTableCell(item.title || 'Untitled', 100);
    const url = GistifyMarkdown.sanitizeTableCell(item.url || item.key || '', 220);
    const reason = GistifyMarkdown.sanitizeTableCell(item.reason || 'Unknown error', 140);
    const status = item.status === 'retry'
      ? `Retrying (${Number(item.attempts) || 1}/${maxAttempts})`
      : 'Needs manual';
    lines.push(`| ${added} | ${title} | ${url} | ${reason} | ${status} |`);
  }

  return `${lines.join('\n')}\n`;
}

function writeMissedFile(repoPath, state, maxAttempts = MAX_RETRY_ATTEMPTS) {
  const missedPath = path.join(repoPath, MISSED_FILENAME);
  const content = buildMissedMarkdown(state, maxAttempts);
  fs.writeFileSync(missedPath, content, 'utf8');
  return missedPath;
}

function runGit(repoPath, args) {
  return execFileSync('git', args, {
    cwd: repoPath,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function hasGitRemote(repoPath) {
  try {
    const remotes = runGit(repoPath, ['remote']);
    return Boolean(remotes);
  } catch {
    return false;
  }
}

function gitPullRebase(repoPath) {
  if (!hasGitRemote(repoPath)) {
    return { ok: true, skipped: true, note: 'no remote configured' };
  }
  try {
    runGit(repoPath, ['pull', '--rebase', '--autostash']);
    return { ok: true, skipped: false, note: 'pulled' };
  } catch (err) {
    const detail = (err.stderr || err.message || '').toString().trim();
    return { ok: false, skipped: false, note: `pull failed: ${detail}` };
  }
}

function gitPush(repoPath, committed) {
  try {
    runGit(repoPath, ['push']);
    return { committed, pushed: true, note: 'pushed' };
  } catch (err) {
    const detail = (err.stderr || err.message || '').toString().trim();
    return {
      committed,
      pushed: false,
      note: `push failed (${detail.split('\n')[0] || 'offline'}); commits kept locally`
    };
  }
}

function gitRetryPush(repoPath) {
  const noChanges = { committed: false, pushed: false, note: 'no changes' };
  if (!hasGitRemote(repoPath)) return noChanges;

  let pending;
  try {
    pending = runGit(repoPath, ['rev-list', '--max-count=1', '@{upstream}..HEAD']);
  } catch {
    // An unpublished branch can still use Git's configured push destination.
    try {
      runGit(repoPath, ['rev-parse', '--quiet', '--verify', 'HEAD']);
    } catch {
      return noChanges;
    }
    return gitPush(repoPath, false);
  }
  if (!pending) return noChanges;

  const push = gitPush(repoPath, false);
  if (push.pushed || runGit(repoPath, ['status', '--porcelain'])) return push;

  // The remote may have advanced since the original push. Rebase only a clean checkout.
  const pull = gitPullRebase(repoPath);
  if (!pull.ok) return { ...push, note: `${push.note}; ${pull.note}` };
  return gitPush(repoPath, false);
}

function gitCommitAndPush(repoPath, message, files = []) {
  const paths = [...new Set(files)];
  if (paths.length === 0) return gitRetryPush(repoPath);
  runGit(repoPath, ['--literal-pathspecs', 'add', '--', ...paths]);
  const changed = runGit(repoPath, ['--literal-pathspecs', 'diff', '--cached', '--name-only', '--', ...paths]);
  if (!changed) return gitRetryPush(repoPath);

  runGit(repoPath, ['--literal-pathspecs', 'commit', '--only', '-m', message, '--', ...paths]);

  if (!hasGitRemote(repoPath)) {
    return { committed: true, pushed: false, note: 'committed locally (no remote)' };
  }
  return gitPush(repoPath, true);
}

module.exports = {
  MISSED_FILENAME,
  writeSummaryFile,
  appendIndexRow,
  buildMissedMarkdown,
  writeMissedFile,
  gitPullRebase,
  gitCommitAndPush,
  gitRetryPush
};
