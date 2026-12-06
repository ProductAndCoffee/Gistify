'use strict';

const fs = require('node:fs');
const path = require('node:path');

function formatLogTimestamp(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  const ss = String(dt.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${d}_${hh}-${mm}-${ss}`;
}

function pruneOldLogs(logDir, retentionDays = 30, nowMs = Date.now()) {
  if (!fs.existsSync(logDir) || retentionDays <= 0) return 0;
  const cutoffMs = nowMs - retentionDays * 24 * 60 * 60 * 1000;
  let removed = 0;

  for (const name of fs.readdirSync(logDir)) {
    if (name === 'latest.log' || !name.endsWith('.log')) continue;
    const fullPath = path.join(logDir, name);
    try {
      const stat = fs.lstatSync(fullPath);
      if (stat.isFile() && stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(fullPath);
        removed += 1;
      }
    } catch {
      // ignore individual file errors
    }
  }
  return removed;
}

function createRunLogger({ logDir, retentionDays = 30, echo = true, now = new Date(), secret = '',
  runId, onLog = () => {} }) {
  fs.mkdirSync(logDir, { recursive: true });
  const pruned = pruneOldLogs(logDir, retentionDays, now.getTime());

  const suffix = runId ? `-${runId}` : '';
  const fileName = `${formatLogTimestamp(now)}${suffix}.log`;
  const logPath = path.join(logDir, fileName);
  const latestPath = path.join(logDir, 'latest.log');
  const lines = [];

  function write(line) {
    const message = secret ? line.replaceAll(secret, '[redacted]') : line;
    lines.push(message);
    onLog(message);
    if (echo) {
      process.stdout.write(`${message}\n`);
    }
  }

  function flush() {
    fs.writeFileSync(logPath, `${lines.join('\n')}\n`, 'utf8');
    try {
      fs.rmSync(latestPath, { force: true });
      fs.symlinkSync(fileName, latestPath);
    } catch {
      // symlink failure is non-fatal
    }
    return { logPath, latestPath, pruned };
  }

  return {
    logPath,
    latestPath,
    pruned,
    write,
    flush
  };
}

module.exports = {
  formatLogTimestamp,
  pruneOldLogs,
  createRunLogger
};
