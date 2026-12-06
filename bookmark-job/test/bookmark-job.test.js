'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const { parseCliArgs, resolveTimeWindow } = require('../lib/cli-args.js');
const { queryBookmarks } = require('../lib/bookmarks.js');
const {
  normalizeUrl,
  loadState,
  saveState,
  shouldProcess,
  recordFailure
} = require('../lib/state.js');
const { extractArticle } = require('../lib/extract.js');
const { writeSummaryFile, buildMissedMarkdown } = require('../lib/repo.js');
const { createRunLogger, pruneOldLogs } = require('../lib/logger.js');
const { runBookmarkJob } = require('../lib/runner.js');
const { runRecordedCLI } = require('../lib/history.js');
const {
  acquireLock,
  checkConnectivity,
  formatNotificationMessage,
  sendMacNotification
} = require('../lib/runtime.js');
const { runDismissCommand, runRetryCommand } = require('../lib/commands.js');
const { buildLaunchdPlist, installSchedule } = require('../lib/schedule.js');

function makeLongArticleHtml(title, repeat = 45) {
  const para = 'Distributed systems rely on clear invariants, idempotent operations, and careful failure handling to remain reliable under partial outages and network partitions. ';
  return `<!doctype html>
<html>
  <head><title>${title}</title></head>
  <body>
    <article>
      <h1>${title}</h1>
      <p>${para.repeat(repeat)}</p>
    </article>
  </body>
</html>`;
}

function createMockPlacesDb(dir) {
  const dbPath = path.join(dir, 'places.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE moz_places (
      id INTEGER PRIMARY KEY,
      url TEXT NOT NULL,
      title TEXT
    );
    CREATE TABLE moz_bookmarks (
      id INTEGER PRIMARY KEY,
      type INTEGER NOT NULL,
      fk INTEGER,
      parent INTEGER,
      title TEXT,
      dateAdded INTEGER
    );
  `);

  const nowMs = Date.UTC(2026, 11, 6, 10, 0, 0);
  const dayMs = 24 * 60 * 60 * 1000;

  // Folders: root(1), Digest(10), Digest/Sub(11), Other(20)
  db.exec(`
    INSERT INTO moz_bookmarks (id, type, fk, parent, title, dateAdded) VALUES
      (1, 2, NULL, 0, 'root', ${nowMs * 1000}),
      (10, 2, NULL, 1, 'Digest', ${nowMs * 1000}),
      (11, 2, NULL, 10, 'Subtopic', ${nowMs * 1000}),
      (20, 2, NULL, 1, 'Other', ${nowMs * 1000});
  `);

  const places = [
    [101, 'https://example.com/good-post?utm_source=hn#top', 'Good Post'],
    [102, 'https://paywall.example/article', 'Paywalled Article'],
    [103, 'https://flaky.example/post', 'Flaky Post'],
    [104, 'https://www.youtube.com/watch?v=123', 'Video'],
    [105, 'https://example.com/old-post', 'Old Post'],
    [106, 'https://example.com/other-folder', 'Other Folder Post']
  ];
  const insertPlace = db.prepare('INSERT INTO moz_places (id, url, title) VALUES (?, ?, ?)');
  for (const row of places) insertPlace.run(...row);

  const bookmarks = [
    [201, 1, 101, 10, 'Good Post', (nowMs - 1 * dayMs) * 1000],
    [202, 1, 102, 11, 'Paywalled Article', (nowMs - 2 * dayMs) * 1000],
    [203, 1, 103, 10, 'Flaky Post', (nowMs - 3 * dayMs) * 1000],
    [204, 1, 104, 10, 'Video', (nowMs - 1 * dayMs) * 1000],
    [205, 1, 105, 10, 'Old Post', (nowMs - 40 * dayMs) * 1000],
    [206, 1, 106, 20, 'Other Folder Post', (nowMs - 1 * dayMs) * 1000]
  ];
  const insertBm = db.prepare(
    'INSERT INTO moz_bookmarks (id, type, fk, parent, title, dateAdded) VALUES (?, ?, ?, ?, ?, ?)'
  );
  for (const row of bookmarks) insertBm.run(...row);

  // Keep WAL active by leaving db open until caller closes, or close cleanly
  return { db, dbPath, nowMs };
}

test('parseCliArgs and resolveTimeWindow handle time flags and reject conflicts', () => {
  const args = parseCliArgs(['--since', '2026-12-01', '--until', '2026-12-05', '--dry-run', '--force']);
  assert.equal(args.since, '2026-12-01');
  assert.equal(args.until, '2026-12-05');
  assert.equal(args.dryRun, true);
  assert.equal(args.force, true);

  const win = resolveTimeWindow(args, 14, new Date('2026-12-06T12:00:00Z'));
  assert.equal(win.label, '2026-12-01..2026-12-05');
  assert.ok(win.sinceMs < win.untilMs);

  const allWin = resolveTimeWindow(parseCliArgs(['--all']), 14);
  assert.equal(allWin.sinceMs, null);
  assert.equal(allWin.untilMs, null);

  assert.throws(() => parseCliArgs(['--days', '7', '--today']), /Cannot combine/);
  assert.throws(() => parseCliArgs(['--since', '2026-99-99']), /Invalid calendar date/);
});

test('normalizeUrl strips tracking params, fragments, and trailing slashes', () => {
  assert.equal(
    normalizeUrl('https://Example.com/post/?utm_source=tw&b=2&fbclid=abc&a=1#section'),
    'https://example.com/post?a=1&b=2'
  );
  assert.equal(
    normalizeUrl('https://example.com/'),
    'https://example.com/'
  );
});

test('state retry policy retries up to 3 times then marks permanent failed', () => {
  const state = {};
  const bm = { bookmarkId: 1, title: 'T', url: 'https://a.test/1', dateAdded: '2026-12-05T00:00:00Z' };
  const key = normalizeUrl(bm.url);

  let e = recordFailure(state, key, bm, { reason: 'timeout', retryable: true, nowIso: '2026-12-05T01:00:00Z' });
  assert.equal(e.status, 'retry');
  assert.equal(shouldProcess(e), true);

  e = recordFailure(state, key, bm, { reason: 'timeout', retryable: true, nowIso: '2026-12-05T02:00:00Z' });
  assert.equal(e.status, 'retry');
  assert.equal(shouldProcess(e), true);

  e = recordFailure(state, key, bm, { reason: 'timeout', retryable: true, nowIso: '2026-12-05T03:00:00Z' });
  assert.equal(e.status, 'failed');
  assert.equal(e.retryable, false);
  assert.equal(shouldProcess(e), false);
  assert.equal(shouldProcess(e, { force: true }), true);
});

test('queryBookmarks snapshots active WAL database and filters by folder, window, and ignoreDomains', () => {
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'gistify-prof-'));
  const { db, nowMs } = createMockPlacesDb(tmpProfile);

  try {
    const res = queryBookmarks({
      profilePath: tmpProfile,
      bookmarkFolder: 'Digest',
      sinceMs: nowMs - 14 * 24 * 60 * 60 * 1000,
      untilMs: nowMs,
      ignoreDomains: ['youtube.com']
    });

    assert.equal(res.folderFound, true);
    assert.equal(res.bookmarks.length, 3); // Good Post, Paywalled (in subfolder), Flaky
    assert.equal(res.ignored.length, 1); // YouTube
    assert.equal(res.ignored[0].url, 'https://www.youtube.com/watch?v=123');
  } finally {
    db.close();
    fs.rmSync(tmpProfile, { recursive: true, force: true });
  }
});

test('extractArticle handles valid HTML, paywalls, Cloudflare challenges, non-HTML, and HTTP errors', async () => {
  const okRes = await extractArticle('https://example.com/ok', {
    fetchImpl: async () => new Response(makeLongArticleHtml('Great Essay'), {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' }
    })
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.tier, 'tier1');
  assert.ok(okRes.wordCount >= 200);

  const shortRes = await extractArticle('https://example.com/short', {
    fetchImpl: async () => new Response('<html><head><title>Short</title></head><body><article><p>Only ten words here.</p></article></body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' }
    })
  });
  assert.equal(shortRes.ok, false);
  assert.equal(shortRes.status, 'failed');
  assert.equal(shortRes.retryable, false);

  const cfRes = await extractArticle('https://example.com/cf', {
    fetchImpl: async () => new Response('<html><head><title>Just a moment...</title></head><body><p>Checking your browser before accessing...</p></body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' }
    })
  });
  assert.equal(cfRes.ok, false);
  assert.equal(cfRes.status, 'failed');

  const pdfRes = await extractArticle('https://example.com/doc', {
    fetchImpl: async () => new Response('%PDF-1.7', {
      status: 200,
      headers: { 'content-type': 'application/pdf' }
    })
  });
  assert.equal(pdfRes.ok, false);
  assert.equal(pdfRes.status, 'skipped');

  const err403 = await extractArticle('https://example.com/403', {
    fetchImpl: async () => new Response('Forbidden', { status: 403, statusText: 'Forbidden' })
  });
  assert.equal(err403.status, 'failed');
  assert.equal(err403.retryable, false);

  const err503 = await extractArticle('https://example.com/503', {
    fetchImpl: async () => new Response('Unavailable', { status: 503, statusText: 'Service Unavailable' })
  });
  assert.equal(err503.status, 'retry');
  assert.equal(err503.retryable, true);
});

test('writeSummaryFile avoids collisions and logger prunes old logs with latest.log symlink', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gistify-repo-'));
  try {
    const first = writeSummaryFile({
      repoPath: tmpDir,
      basePath: 'summaries',
      topic: 'engineering',
      date: '2026-12-06',
      slug: 'My Post',
      content: '# First\n'
    });
    const second = writeSummaryFile({
      repoPath: tmpDir,
      basePath: 'summaries',
      topic: 'engineering',
      date: '2026-12-06',
      slug: 'My Post',
      content: '# Second\n'
    });
    assert.equal(first.relPath, 'summaries/engineering/2026-12-06-my-post.md');
    assert.equal(second.relPath, 'summaries/engineering/2026-12-06-my-post-2.md');

    const logDir = path.join(tmpDir, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const oldLog = path.join(logDir, '2025-01-01_00-00-00.log');
    fs.writeFileSync(oldLog, 'old', 'utf8');
    const oldTime = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldLog, oldTime, oldTime);

    const logger = createRunLogger({ logDir, retentionDays: 30, echo: false });
    logger.write('hello log');
    const info = logger.flush();

    assert.equal(fs.existsSync(oldLog), false);
    assert.equal(fs.existsSync(info.logPath), true);
    assert.equal(fs.readFileSync(info.latestPath, 'utf8').trim(), 'hello log');
    assert.equal(pruneOldLogs(logDir, 30), 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('end-to-end runBookmarkJob summarizes, writes INDEX.md & MISSED.md, commits & pushes, and is idempotent', async () => {
  const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gistify-e2e-'));
  const profileDir = path.join(rootTmp, 'profile');
  const bareRemote = path.join(rootTmp, 'remote.git');
  const workRepo = path.join(rootTmp, 'repo');
  const statePath = path.join(rootTmp, 'state.json');
  const logDir = path.join(rootTmp, 'runs');

  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(bareRemote, { recursive: true });
  fs.mkdirSync(workRepo, { recursive: true });

  const { db, nowMs } = createMockPlacesDb(profileDir);

  try {
    execFileSync('git', ['init', '--bare', bareRemote], { stdio: 'ignore' });
    execFileSync('git', ['init', workRepo], { stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@gistify.local'], { cwd: workRepo });
    execFileSync('git', ['config', 'user.name', 'Gistify Test'], { cwd: workRepo });
    fs.writeFileSync(path.join(workRepo, 'README.md'), '# Summaries\n', 'utf8');
    execFileSync('git', ['add', 'README.md'], { cwd: workRepo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: workRepo });
    execFileSync('git', ['remote', 'add', 'origin', bareRemote], { cwd: workRepo });
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: workRepo, encoding: 'utf8' }).trim();
    execFileSync('git', ['push', '-u', 'origin', branch], { cwd: workRepo, stdio: 'ignore' });

    fs.writeFileSync(path.join(workRepo, 'staged.txt'), 'Keep staged\n');
    execFileSync('git', ['add', 'staged.txt'], { cwd: workRepo });
    fs.appendFileSync(path.join(workRepo, 'README.md'), 'Keep unstaged\n');
    fs.writeFileSync(path.join(workRepo, 'untracked.txt'), 'Keep untracked\n');

    let llmCalls = 0;
    const mockFetch = async (url) => {
      if (url.includes('generativelanguage.googleapis.com')) {
        llmCalls += 1;
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                title: 'Distributed Systems Reliability',
                topic: 'engineering',
                gist: 'Idempotency and clear invariants keep systems reliable.',
                tags: ['distributed-systems', 'reliability'],
                summary: 'A concise overview of designing resilient distributed systems.',
                key_insights: ['Prefer idempotent operations'],
                notable_opinions: ['Simplicity beats cleverness'],
                highlights: ['Clear invariants prevent silent corruption']
              })
            }
          }]
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.startsWith('https://example.com/good-post')) {
        return new Response(makeLongArticleHtml('Good Post'), {
          status: 200,
          headers: { 'content-type': 'text/html' }
        });
      }
      if (url.startsWith('https://paywall.example/article')) {
        return new Response('Forbidden', { status: 403, statusText: 'Forbidden' });
      }
      if (url.startsWith('https://flaky.example/post')) {
        return new Response('Service Unavailable', { status: 503, statusText: 'Service Unavailable' });
      }
      return new Response('Not Found', { status: 404 });
    };

    const config = {
      firefoxProfilePath: profileDir,
      bookmarkFolder: 'Digest',
      lookbackDays: 14,
      ignoreDomains: ['youtube.com'],
      repoPath: workRepo,
      basePath: 'summaries',
      provider: 'gemini',
      apiKey: 'test-key',
      topics: ['ai', 'engineering', 'other'],
      logRetentionDays: 30,
      statePath,
      logDir
    };

    // 1. Dry run should not call LLM or write state
    const dryRes = await runBookmarkJob({
      config,
      cliArgs: parseCliArgs(['--dry-run']),
      deps: { fetchImpl: mockFetch, echo: false, now: () => new Date(nowMs) }
    });
    assert.equal(dryRes.candidates.length, 3);
    assert.equal(llmCalls, 0);
    assert.equal(fs.existsSync(statePath), false);

    // 2. Real run
    const notifications = [];
    const run1 = await runBookmarkJob({
      config: { ...config, notifyOnActivity: true },
      cliArgs: parseCliArgs([]),
      deps: {
        fetchImpl: mockFetch,
        echo: false,
        now: () => new Date(nowMs),
        checkConnectivity: async () => true,
        sendMacNotification: (payload) => { notifications.push(payload); return true; }
      }
    });

    assert.equal(run1.stats.saved, 1);
    assert.equal(run1.stats.failed, 1);
    assert.equal(run1.stats.retrying, 1);
    assert.equal(run1.stats.gitStatus, 'pushed');
    assert.equal(llmCalls, 1);
    assert.equal(notifications.length, 1);
    assert.match(notifications[0].message, /1 bookmark summarized, 1 missed/);

    const indexContent = fs.readFileSync(path.join(workRepo, 'INDEX.md'), 'utf8');
    assert.match(indexContent, /Distributed Systems Reliability/);
    assert.match(indexContent, /summaries\/engineering\/2026-12-05-distributed-systems-reliability\.md/);

    const missedContent = fs.readFileSync(path.join(workRepo, 'MISSED.md'), 'utf8');
    assert.match(missedContent, /Paywalled Article.*Needs manual/);
    assert.match(missedContent, /Flaky Post.*Retrying \(1\/3\)/);

    const savedState = loadState(statePath);
    assert.equal(savedState['https://example.com/good-post'].status, 'done');
    assert.equal(savedState['https://paywall.example/article'].status, 'failed');
    assert.equal(savedState['https://flaky.example/post'].status, 'retry');

    // Verify commit reached bare remote
    const remoteLog = execFileSync('git', ['log', '--oneline', '-n', '1'], { cwd: bareRemote, encoding: 'utf8' });
    assert.match(remoteLog, /chore: summarize 1 bookmark \(2 missed\)/);
    const gitStatus = () => execFileSync('git', ['status', '--porcelain'], { cwd: workRepo, encoding: 'utf8' });
    assert.equal(gitStatus(), ' M README.md\nA  staged.txt\n?? untracked.txt\n');

    // 3. Second run: skips done & permanent failed, retries only flaky
    const rejectPush = path.join(bareRemote, 'hooks', 'pre-receive');
    fs.writeFileSync(rejectPush, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const run2 = await runBookmarkJob({
      config,
      cliArgs: parseCliArgs([]),
      deps: {
        fetchImpl: mockFetch,
        echo: false,
        now: () => new Date(nowMs + 1000),
        checkConnectivity: async () => true,
        sendMacNotification: () => true
      }
    });
    assert.equal(run2.stats.saved, 0);
    assert.equal(run2.stats.retrying, 1);
    assert.match(run2.stats.gitStatus, /push failed/);
    assert.equal(llmCalls, 1);

    // Verify MISSED.md shows Retrying (2/3)
    const missed2 = buildMissedMarkdown(loadState(statePath));
    assert.match(missed2, /Retrying \(2\/3\)/);

    // Recover the rejected push when there are no bookmarks in the selected window.
    fs.rmSync(rejectPush);
    const idleRun = await runBookmarkJob({
      config,
      cliArgs: parseCliArgs(['--since', '2026-12-06']),
      deps: {
        fetchImpl: mockFetch,
        echo: false,
        now: () => new Date(nowMs + 2000),
        checkConnectivity: async () => true
      }
    });
    const gitHead = (cwd) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
    assert.equal(idleRun.stats.scanned, 0);
    assert.equal(idleRun.stats.gitStatus, 'pushed');
    assert.equal(gitHead(bareRemote), gitHead(workRepo));
    assert.equal(gitStatus(), ' M README.md\nA  staged.txt\n?? untracked.txt\n');
    assert.equal(llmCalls, 1);
  } finally {
    db.close();
    fs.rmSync(rootTmp, { recursive: true, force: true });
  }
});

test('runBookmarkJob commits completed bookmarks before rethrowing a fatal provider error', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gistify-fatal-provider-'));
  const repoPath = path.join(tmpDir, 'repo');
  const statePath = path.join(tmpDir, 'state.json');
  const { db, nowMs } = createMockPlacesDb(tmpDir);

  try {
    fs.mkdirSync(repoPath);
    const git = (...args) => execFileSync('git', args, { cwd: repoPath, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.email', 'test@gistify.local');
    git('config', 'user.name', 'Gistify Test');

    const config = {
      firefoxProfilePath: tmpDir,
      bookmarkFolder: 'Digest',
      lookbackDays: 14,
      ignoreDomains: ['youtube.com'],
      repoPath,
      provider: 'openai',
      apiKey: 'test-key',
      topics: ['other'],
      statePath,
      logDir: path.join(tmpDir, 'logs')
    };
    const extractedUrls = [];
    let providerCalls = 0;
    const deps = {
      now: () => new Date(nowMs),
      echo: false,
      checkConnectivity: async () => true,
      extractArticle: async (url) => {
        extractedUrls.push(normalizeUrl(url));
        return { ok: true, textContent: 'Article text', tier: 'tier1', wordCount: 250 };
      },
      fetchImpl: async () => {
        providerCalls += 1;
        if (providerCalls === 2) {
          return new Response('Mock invalid API key', { status: 401 });
        }
        const content = JSON.stringify({
          title: 'Completed Post',
          topic: 'other',
          gist: 'Test gist',
          summary: 'Test summary'
        });
        return Response.json({ choices: [{ message: { content } }] });
      }
    };

    await assert.rejects(runBookmarkJob({ config, cliArgs: parseCliArgs([]), deps }), {
      message: 'LLM API error (401): Mock invalid API key',
      fatalProviderError: true
    });

    const savedUrl = 'https://flaky.example/post';
    assert.deepEqual(extractedUrls, [savedUrl, 'https://paywall.example/article']);
    const state = loadState(statePath);
    assert.deepEqual(Object.keys(state), [savedUrl]);
    assert.equal(state[savedUrl].status, 'done');
    assert.match(git('show', 'HEAD:INDEX.md'), /Completed Post/);
    assert.match(git('show', `HEAD:${state[savedUrl].summaryPath}`), /Completed Post/);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(fs.existsSync(path.join(tmpDir, 'run.lock')), false);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('stopping a desktop run saves completed work and reports the remaining progress', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gistify-cancel-'));
  const repoPath = path.join(tmpDir, 'repo');
  const statePath = path.join(tmpDir, 'state.json');
  const { db, nowMs } = createMockPlacesDb(tmpDir);
  try {
    fs.mkdirSync(repoPath);
    execFileSync('git', ['init', '-q'], { cwd: repoPath });
    execFileSync('git', ['config', 'user.email', 'test@gistify.local'], { cwd: repoPath });
    execFileSync('git', ['config', 'user.name', 'Gistify Test'], { cwd: repoPath });
    const config = {
      firefoxProfilePath: tmpDir,
      bookmarkFolder: 'Digest',
      ignoreDomains: ['youtube.com'],
      lookbackDays: 14,
      repoPath,
      provider: 'openai',
      apiKey: 'mock-key',
      topics: ['other'],
      statePath,
      logDir: path.join(tmpDir, 'logs')
    };
    let stopRequested = false;
    const progress = [];
    const result = await runBookmarkJob({
      config,
      cliArgs: parseCliArgs([]),
      shouldStop: () => stopRequested,
      onProgress: event => progress.push(event),
      deps: {
        now: () => new Date(nowMs),
        echo: false,
        checkConnectivity: async () => true,
        extractArticle: async () => ({ ok: true, textContent: 'Article text' }),
        fetchImpl: async () => {
          stopRequested = true;
          const content = JSON.stringify({ title: 'Saved before stop', topic: 'other', summary: 'Test summary' });
          return Response.json({ choices: [{ message: { content } }] });
        }
      }
    });
    assert.equal(result.stopped, true);
    assert.equal(result.stats.saved, 1);
    assert.deepEqual(progress.at(-1), { phase: 'Saving results', processed: 1, total: 3 });
    assert.equal(loadState(statePath)['https://flaky.example/post'].status, 'done');
    const committedIndex = execFileSync('git', ['show', 'HEAD:INDEX.md'], { cwd: repoPath, encoding: 'utf8' });
    assert.match(committedIndex, /Saved before stop/);
    assert.equal(fs.existsSync(path.join(tmpDir, 'run.lock')), false);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('a terminal run streams history and honors a stop request from the dashboard', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gistify-cli-history-'));
  const { db, nowMs } = createMockPlacesDb(tmpDir);
  const historyRoot = path.join(tmpDir, 'app-data');
  const repoPath = path.join(tmpDir, 'repo');
  const runsDir = path.join(historyRoot, 'Runs');
  const config = {
    firefoxProfilePath: tmpDir,
    bookmarkFolder: 'Digest',
    ignoreDomains: ['youtube.com'],
    lookbackDays: 14,
    repoPath,
    provider: 'openai',
    apiKey: 'synthetic-key',
    topics: ['other'],
    statePath: path.join(tmpDir, 'state.json'),
    logDir: path.join(tmpDir, 'cli-logs')
  };

  try {
    fs.mkdirSync(repoPath);
    execFileSync('git', ['init', '-q'], { cwd: repoPath });
    execFileSync('git', ['config', 'user.email', 'test@gistify.local'], { cwd: repoPath });
    execFileSync('git', ['config', 'user.name', 'Gistify Test'], { cwd: repoPath });
    const read = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const live = runRecordedCLI({
      cliArgs: parseCliArgs(['--all']),
      root: historyRoot,
      now: new Date(nowMs),
      loadConfig: () => config,
      runJob: options => runBookmarkJob({
        ...options,
        deps: {
          now: () => new Date(nowMs),
          echo: false,
          checkConnectivity: async () => true,
          extractArticle: async () => ({ ok: true, textContent: 'A test article' }),
          fetchImpl: async () => {
            const [id] = fs.readdirSync(runsDir);
            const dir = path.join(runsDir, id);
            const metadata = read(dir, 'run.json');
            assert.equal(metadata.id, id);
            assert.equal(metadata.status, 'running');
            assert.equal(metadata.source, 'cli');
            assert.equal(metadata.trigger, 'manual');
            assert.equal(metadata.windowLabel, 'all');
            assert.equal(read(dir, 'progress.json').total, 4);
            assert.match(fs.readFileSync(path.join(dir, 'console.log'), 'utf8'), /Trigger: manual/);
            fs.writeFileSync(path.join(dir, 'stop'), '');
            const content = JSON.stringify({ title: 'Saved before stop', topic: 'other', summary: 'Test summary' });
            return Response.json({ choices: [{ message: { content } }] });
          }
        }
      })
    });
    const result = await live;
    const [id] = fs.readdirSync(runsDir);
    const dir = path.join(runsDir, id);
    const metadata = read(dir, 'run.json');
    assert.equal(result.stopped, true);
    assert.equal(metadata.status, 'stopped');
    assert.equal(metadata.stats.saved, 1);
    assert.equal(metadata.jobLog, result.logPath);
    assert.ok(path.basename(result.logPath).includes(id));
    assert.match(fs.readFileSync(path.join(dir, 'console.log'), 'utf8'), /\[STOPPED\]/);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'), /synthetic-key/);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('the CLI scheduler invocation records finished runs and startup failures in app history', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gistify-cli-scheduled-history-'));
  const { db } = createMockPlacesDb(tmpDir);
  const configPath = path.join(tmpDir, 'config.json');
  const historyRoot = path.join(tmpDir, 'app-data');
  const runsDir = path.join(historyRoot, 'Runs');
  const executable = path.join(__dirname, '..', 'bin', 'gistify-job.js');
  const env = { ...process.env, GISTIFY_APP_DATA_DIR: historyRoot };

  try {
    fs.writeFileSync(configPath, JSON.stringify({
      firefoxProfilePath: tmpDir,
      bookmarkFolder: 'Digest',
      statePath: path.join(tmpDir, 'state.json'),
      logDir: path.join(tmpDir, 'logs')
    }));
    execFileSync(process.execPath, [executable, '--trigger', 'scheduled', '--config', configPath,
      '--all', '--dry-run'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const failed = spawnSync(process.execPath, [executable, '--trigger', 'scheduled',
      '--config', path.join(tmpDir, 'missing.json')], { env });
    assert.equal(failed.status, 1);

    const records = fs.readdirSync(runsDir).map(id =>
      JSON.parse(fs.readFileSync(path.join(runsDir, id, 'run.json'), 'utf8')));
    assert.equal(records.length, 2);
    assert.ok(records.every(run => run.source === 'cli' && run.trigger === 'scheduled' && run.endedAt));
    const finished = records.find(run => run.status === 'completed');
    assert.equal(finished.dryRun, true);
    assert.match(fs.readFileSync(path.join(runsDir, finished.id, 'console.log'), 'utf8'), /DRY RUN/);
    const failure = records.find(run => run.status === 'failed');
    assert.match(failure.note, /Config file not found/);
    assert.match(fs.readFileSync(path.join(runsDir, failure.id, 'console.log'), 'utf8'), /\[ERROR\]/);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 2: lockfile prevents overlap and clears stale locks; offline check exits cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gistify-lock-'));
  const lockPath = path.join(tmpDir, 'run.lock');
  try {
    const lock1 = acquireLock(lockPath);
    assert.equal(lock1.acquired, true);

    const lock2 = acquireLock(lockPath);
    assert.equal(lock2.acquired, false);

    const oldTime = new Date(Date.now() - 40 * 60 * 1000);
    fs.utimesSync(lockPath, oldTime, oldTime);
    assert.equal(acquireLock(lockPath).acquired, false);

    // A stale lock with no live owner can be reclaimed.
    fs.writeFileSync(lockPath, '{}\n');
    fs.utimesSync(lockPath, oldTime, oldTime);

    const lock3 = acquireLock(lockPath);
    assert.equal(lock3.acquired, true);
    lock3.release();
    assert.equal(fs.existsSync(lockPath), false);

    const offline = await checkConnectivity('api.openai.com', {
      lookupImpl: async () => { throw new Error('ENOTFOUND'); }
    });
    assert.equal(offline, false);

    assert.equal(formatNotificationMessage({ saved: 3, newMisses: 1 }), '3 bookmarks summarized, 1 missed (see MISSED.md)');
    let invokedArgs = null;
    const sent = sendMacNotification({
      title: 'Gistify Job',
      message: '2 bookmarks summarized',
      platform: 'darwin',
      execFileSyncImpl: (cmd, args) => { invokedArgs = { cmd, args }; }
    });
    assert.equal(sent, true);
    assert.equal(invokedArgs.cmd, 'osascript');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 2: Tier 2 jina fallback recovers 403 and skips 404/Non-HTML', async () => {
  const longText = 'Title: Recovered Essay\nURL Source: https://blocked.example/post\nMarkdown Content:\n' +
    'Deep architectural insights about browser extensions and local-first tools. '.repeat(35);

  const res403 = await extractArticle('https://blocked.example/post', {
    fallbackReader: 'jina',
    fetchImpl: async (url) => {
      if (url.startsWith('https://r.jina.ai/')) {
        return new Response(longText, { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      return new Response('Forbidden', { status: 403, statusText: 'Forbidden' });
    }
  });
  assert.equal(res403.ok, true);
  assert.equal(res403.tier, 'tier2-jina');
  assert.equal(res403.title, 'Recovered Essay');

  let jinaCalledOn404 = false;
  const res404 = await extractArticle('https://blocked.example/missing', {
    fallbackReader: 'jina',
    fetchImpl: async (url) => {
      if (url.startsWith('https://r.jina.ai/')) jinaCalledOn404 = true;
      return new Response('Not Found', { status: 404, statusText: 'Not Found' });
    }
  });
  assert.equal(res404.ok, false);
  assert.equal(jinaCalledOn404, false);
});

test('Phase 2: retry and dismiss subcommands update state.json, INDEX.md, and MISSED.md', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gistify-cmds-'));
  const repoDir = path.join(tmpDir, 'repo');
  const statePath = path.join(tmpDir, 'state.json');
  fs.mkdirSync(repoDir, { recursive: true });

  try {
    execFileSync('git', ['init', repoDir], { stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@gistify.local'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Gistify Test'], { cwd: repoDir });

    saveState(statePath, {
      'https://example.com/missed-1': {
        bookmarkId: 1,
        title: 'Missed One',
        url: 'https://example.com/missed-1',
        dateAdded: '2026-12-05T10:00:00Z',
        status: 'failed',
        reason: 'HTTP 403 Forbidden',
        attempts: 1,
        retryable: false
      },
      'https://example.com/missed-2': {
        bookmarkId: 2,
        title: 'Missed Two',
        url: 'https://example.com/missed-2',
        dateAdded: '2026-12-05T11:00:00Z',
        status: 'failed',
        reason: 'Paywall',
        attempts: 1,
        retryable: false
      }
    });

    const config = {
      repoPath: repoDir,
      basePath: 'summaries',
      provider: 'openai',
      model: 'gpt-6-luna',
      apiKey: 'test-key',
      topics: ['engineering', 'other'],
      fallbackReader: 'jina',
      statePath
    };

    const lock = acquireLock(path.join(tmpDir, 'run.lock'));
    const before = fs.readFileSync(statePath, 'utf8');
    try {
      assert.throws(() => runDismissCommand({ config, url: 'https://example.com/missed-2' }), /already in progress/);
      await assert.rejects(runRetryCommand({ config, url: 'https://example.com/missed-1' }), /already in progress/);
      assert.equal(fs.readFileSync(statePath, 'utf8'), before);
    } finally {
      lock.release();
    }

    // Dismiss missed-2
    const dismissRes = runDismissCommand({ config, url: 'https://example.com/missed-2?utm_source=x' });
    assert.equal(dismissRes.ok, true);
    assert.equal(loadState(statePath)['https://example.com/missed-2'].status, 'dismissed');
    assert.doesNotMatch(fs.readFileSync(path.join(repoDir, 'MISSED.md'), 'utf8'), /Missed Two/);

    // Retry missed-1 (recovers via Tier 2 jina)
    const retryRes = await runRetryCommand({
      config,
      url: 'https://example.com/missed-1',
      deps: {
        fetchImpl: async (url) => {
          if (url.includes('api.openai.com')) {
            assert.throws(
              () => runDismissCommand({ config, url: 'https://example.com/missed-1' }),
              /already in progress/
            );
            return new Response(JSON.stringify({
              choices: [{
                message: {
                  content: JSON.stringify({
                    title: 'Recovered Article',
                    topic: 'engineering',
                    gist: 'Recovered via Tier 2.',
                    tags: ['recovery'],
                    summary: 'Successfully recovered and summarized.',
                    key_insights: ['Tier 2 works']
                  })
                }
              }]
            }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          if (url.startsWith('https://r.jina.ai/')) {
            return new Response(
              'Title: Missed One\nMarkdown Content:\n' + 'Substantive article text about engineering systems. '.repeat(40),
              { status: 200, headers: { 'content-type': 'text/plain' } }
            );
          }
          return new Response('Forbidden', { status: 403 });
        }
      }
    });

    assert.equal(retryRes.ok, true);
    assert.equal(fs.existsSync(path.join(tmpDir, 'run.lock')), false);
    assert.equal(retryRes.tier, 'tier2-jina');
    assert.equal(loadState(statePath)['https://example.com/missed-1'].status, 'done');
    assert.match(fs.readFileSync(path.join(repoDir, 'INDEX.md'), 'utf8'), /Recovered Article/);
    assert.match(fs.readFileSync(path.join(repoDir, 'MISSED.md'), 'utf8'), /No missed bookmarks/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 2: install-schedule generates valid launchd plists for interval and nightly modes', () => {
  const intervalArgs = parseCliArgs(['install-schedule', '--interval', '6', '--dry-run']);
  assert.equal(intervalArgs.command, 'install-schedule');
  assert.equal(intervalArgs.intervalHours, 6);

  const res = installSchedule({
    configPath: '/tmp/my-config.json',
    intervalHours: 6,
    dryRun: true
  });
  assert.equal(res.dryRun, true);
  assert.match(res.plist, /<key>StartInterval<\/key>\s*<integer>21600<\/integer>/);
  assert.match(res.plist, /<string>--trigger<\/string>\s*<string>scheduled<\/string>/);
  assert.match(res.plist, /launchd\.err\.log/);

  const nightlyPlist = buildLaunchdPlist({
    configPath: '/tmp/my-config.json',
    nightly: '22:30'
  });
  assert.match(nightlyPlist, /<key>StartCalendarInterval<\/key>/);
  assert.match(nightlyPlist, /<key>Hour<\/key>\s*<integer>22<\/integer>/);
  assert.match(nightlyPlist, /<key>Minute<\/key>\s*<integer>30<\/integer>/);
});
