'use strict';

const fs = require('node:fs');
const path = require('node:path');
const dns = require('node:dns').promises;
const { execFileSync } = require('node:child_process');

const STALE_LOCK_MS = 30 * 60 * 1000;

function bookmarkJobLockPath(statePath) {
  return path.join(path.dirname(statePath), 'run.lock');
}

function hasLiveLockOwner(lockPath) {
  let pid;
  try {
    ({ pid } = JSON.parse(fs.readFileSync(lockPath, 'utf8')));
  } catch {
    return false;
  }
  if (!Number.isInteger(pid) || pid <= 0) return false;

  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
}

function acquireLock(lockPath, { staleMs = STALE_LOCK_MS, nowMs = Date.now() } = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const tryCreate = () => {
    const fd = fs.openSync(lockPath, 'wx');
    try {
      const payload = JSON.stringify({
        pid: process.pid,
        startedAt: new Date(nowMs).toISOString()
      });
      fs.writeFileSync(fd, `${payload}\n`, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  };

  try {
    tryCreate();
  } catch (err) {
    if (!err || err.code !== 'EEXIST') throw err;

    // Check if existing lock is stale
    let isStale = false;
    try {
      const stat = fs.statSync(lockPath);
      if (nowMs - stat.mtimeMs > staleMs) {
        isStale = true;
      }
    } catch {
      isStale = true;
    }

    if (!isStale || hasLiveLockOwner(lockPath)) {
      return { acquired: false, release() {} };
    }

    fs.rmSync(lockPath, { force: true });
    try {
      tryCreate();
    } catch (retryErr) {
      if (retryErr && retryErr.code === 'EEXIST') {
        return { acquired: false, release() {} };
      }
      throw retryErr;
    }
  }

  let released = false;
  return {
    acquired: true,
    release() {
      if (released) return;
      released = true;
      fs.rmSync(lockPath, { force: true });
    }
  };
}

async function checkConnectivity(hostname, { lookupImpl = dns.lookup, timeoutMs = 4000 } = {}) {
  let timer;
  try {
    await Promise.race([
      lookupImpl(hostname),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS lookup timeout')), timeoutMs);
      })
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function formatNotificationMessage({ saved = 0, newMisses = 0 }) {
  const parts = [];
  if (saved > 0) {
    parts.push(`${saved} bookmark${saved === 1 ? '' : 's'} summarized`);
  }
  if (newMisses > 0) {
    parts.push(`${newMisses} missed (see MISSED.md)`);
  }
  return parts.length > 0 ? parts.join(', ') : '';
}

function sendMacNotification({ title = 'Gistify Job', message, execFileSyncImpl = execFileSync, platform = process.platform }) {
  if (platform !== 'darwin' || !message) {
    return false;
  }
  const safeTitle = String(title).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const safeMsg = String(message).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const script = `display notification "${safeMsg}" with title "${safeTitle}"`;
  try {
    execFileSyncImpl('osascript', ['-e', script], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  STALE_LOCK_MS,
  bookmarkJobLockPath,
  acquireLock,
  checkConnectivity,
  formatNotificationMessage,
  sendMacNotification
};
