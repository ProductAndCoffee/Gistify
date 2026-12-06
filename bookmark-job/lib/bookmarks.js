'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function resolvePlacesFile(profilePath) {
  const stat = fs.existsSync(profilePath) ? fs.statSync(profilePath) : null;
  if (!stat) {
    throw new Error(`Firefox profile path does not exist: ${profilePath}`);
  }
  const dbFile = stat.isDirectory()
    ? path.join(profilePath, 'places.sqlite')
    : profilePath;

  if (!fs.existsSync(dbFile)) {
    throw new Error(`places.sqlite not found at: ${dbFile}`);
  }
  return dbFile;
}

function snapshotPlacesDb(profilePath) {
  const sourceDb = resolvePlacesFile(profilePath);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gistify-places-'));
  const targetDb = path.join(tmpDir, 'places.sqlite');

  fs.copyFileSync(sourceDb, targetDb);
  for (const suffix of ['-wal', '-shm']) {
    const srcSidecar = `${sourceDb}${suffix}`;
    if (fs.existsSync(srcSidecar)) {
      fs.copyFileSync(srcSidecar, `${targetDb}${suffix}`);
    }
  }

  return {
    tmpDir,
    dbPath: targetDb,
    cleanup() {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

function isIgnoredUrl(rawUrl, ignoreDomains = []) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ignored: true, reason: 'Invalid URL' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ignored: true, reason: `Unsupported protocol (${parsed.protocol})` };
  }

  if (parsed.pathname.toLowerCase().endsWith('.pdf')) {
    return { ignored: true, reason: 'PDF URL' };
  }

  const host = parsed.hostname.toLowerCase();
  for (const domain of ignoreDomains) {
    const clean = String(domain || '').trim().toLowerCase();
    if (!clean) continue;
    if (host === clean || host.endsWith(`.${clean}`)) {
      return { ignored: true, reason: `Ignored domain (${clean})` };
    }
  }

  return { ignored: false, reason: null };
}

function queryBookmarks({
  profilePath,
  bookmarkFolder = '',
  sinceMs = null,
  untilMs = null,
  ignoreDomains = []
}) {
  const snapshot = snapshotPlacesDb(profilePath);
  let db;

  try {
    db = new DatabaseSync(snapshot.dbPath, { readOnly: true });

    const params = [];
    const conditions = ['b.type = 1'];
    let folderFound = true;
    let cte = '';

    const trimmedFolder = String(bookmarkFolder || '').trim();
    if (trimmedFolder) {
      const folderRows = db
        .prepare('SELECT id FROM moz_bookmarks WHERE type = 2 AND LOWER(title) = LOWER(?)')
        .all(trimmedFolder);

      if (folderRows.length === 0) {
        folderFound = false;
        return { bookmarks: [], ignored: [], folderFound: false };
      }

      cte = `
        WITH RECURSIVE folder_tree(id) AS (
          SELECT id FROM moz_bookmarks WHERE type = 2 AND LOWER(title) = LOWER(?)
          UNION ALL
          SELECT mb.id FROM moz_bookmarks mb
          INNER JOIN folder_tree ft ON mb.parent = ft.id
          WHERE mb.type = 2
        )
      `;
      params.push(trimmedFolder);
      conditions.push('b.parent IN (SELECT id FROM folder_tree)');
    }

    if (sinceMs !== null && sinceMs !== undefined) {
      conditions.push('b.dateAdded >= ?');
      params.push(Math.floor(sinceMs * 1000));
    }

    if (untilMs !== null && untilMs !== undefined) {
      conditions.push('b.dateAdded <= ?');
      params.push(Math.floor(untilMs * 1000));
    }

    const sql = `
      ${cte}
      SELECT
        b.id AS bookmarkId,
        COALESCE(NULLIF(TRIM(b.title), ''), NULLIF(TRIM(p.title), ''), p.url) AS title,
        p.url AS url,
        b.dateAdded AS dateAddedUs
      FROM moz_bookmarks b
      INNER JOIN moz_places p ON b.fk = p.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY b.dateAdded ASC, b.id ASC
    `;

    const rows = db.prepare(sql).all(...params);
    const bookmarks = [];
    const ignored = [];

    for (const row of rows) {
      const check = isIgnoredUrl(row.url, ignoreDomains);
      const dateAddedIso = new Date(Math.floor(Number(row.dateAddedUs) / 1000)).toISOString();
      const item = {
        bookmarkId: Number(row.bookmarkId),
        title: String(row.title || 'Untitled'),
        url: String(row.url),
        dateAdded: dateAddedIso
      };

      if (check.ignored) {
        ignored.push({ ...item, reason: check.reason });
      } else {
        bookmarks.push(item);
      }
    }

    return { bookmarks, ignored, folderFound };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close errors
      }
    }
    snapshot.cleanup();
  }
}

module.exports = {
  resolvePlacesFile,
  snapshotPlacesDb,
  isIgnoredUrl,
  queryBookmarks
};
