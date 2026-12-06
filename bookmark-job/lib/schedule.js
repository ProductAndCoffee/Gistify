'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DEFAULT_CONFIG_PATH, expandHome } = require('./config.js');

const DEFAULT_LABEL = 'com.gistify.bookmark-job';
const DEFAULT_PLIST_PATH = path.join(
  os.homedir(),
  'Library',
  'LaunchAgents',
  `${DEFAULT_LABEL}.plist`
);
const DEFAULT_STATE_DIR = path.join(os.homedir(), '.local', 'state', 'gistify-job');

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function parseNightlyTime(nightly) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(nightly || '').trim());
  if (!match) {
    throw new Error(`Invalid --nightly time "${nightly}". Expected HH:MM (24-hour, e.g. 22:00).`);
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error(`Invalid --nightly time "${nightly}". Hour must be 0-23, minute 0-59.`);
  }
  return { hour, minute };
}

function buildLaunchdPlist({
  label = DEFAULT_LABEL,
  nodePath = process.execPath,
  cliPath = path.resolve(__dirname, '..', 'bin', 'gistify-job.js'),
  configPath = DEFAULT_CONFIG_PATH,
  stateDir = DEFAULT_STATE_DIR,
  intervalHours = 4,
  nightly = null
}) {
  const absConfigPath = path.resolve(expandHome(configPath));
  const absStateDir = path.resolve(expandHome(stateDir));
  const outLog = path.join(absStateDir, 'launchd.out.log');
  const errLog = path.join(absStateDir, 'launchd.err.log');

  const pathDirs = [
    path.dirname(nodePath),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin'
  ];
  const uniquePath = [...new Set(pathDirs)].join(':');

  const programArgs = [
    nodePath,
    cliPath,
    '--trigger',
    'scheduled',
    '--config',
    absConfigPath
  ];

  let scheduleBlock;
  if (nightly) {
    const { hour, minute } = parseNightlyTime(nightly);
    scheduleBlock = [
      '  <key>StartCalendarInterval</key>',
      '  <dict>',
      '    <key>Hour</key>',
      `    <integer>${hour}</integer>`,
      '    <key>Minute</key>',
      `    <integer>${minute}</integer>`,
      '  </dict>'
    ].join('\n');
  } else {
    const hours = Number(intervalHours) > 0 ? Number(intervalHours) : 4;
    const seconds = Math.round(hours * 3600);
    scheduleBlock = [
      '  <key>StartInterval</key>',
      `  <integer>${seconds}</integer>`
    ].join('\n');
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${programArgs.map(arg => `    <string>${escapeXml(arg)}</string>`).join('\n')}
  </array>
${scheduleBlock}
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escapeXml(uniquePath)}</string>
  </dict>
  <key>StandardOutPath</key>
  <string>${escapeXml(outLog)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(errLog)}</string>
  <key>RunAtLoad</key>
  <false/>
</dict>
</plist>
`;
}

function installSchedule({
  configPath = DEFAULT_CONFIG_PATH,
  intervalHours = 4,
  nightly = null,
  dryRun = false,
  label = DEFAULT_LABEL,
  plistPath = DEFAULT_PLIST_PATH,
  stateDir = DEFAULT_STATE_DIR,
  execFileSyncImpl = execFileSync,
  platform = process.platform
} = {}) {
  const plist = buildLaunchdPlist({
    label,
    configPath,
    stateDir,
    intervalHours,
    nightly
  });

  if (dryRun) {
    return { installed: false, dryRun: true, plistPath, plist };
  }

  if (platform !== 'darwin') {
    throw new Error('install-schedule is only supported on macOS (launchd).');
  }

  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.mkdirSync(path.resolve(expandHome(stateDir)), { recursive: true });
  fs.writeFileSync(plistPath, plist, 'utf8');

  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const domainTarget = uid !== null ? `gui/${uid}` : null;

  if (domainTarget) {
    try {
      execFileSyncImpl('launchctl', ['bootout', domainTarget, plistPath], { stdio: 'ignore' });
    } catch {
      // Ignore if not previously loaded
    }
    execFileSyncImpl('launchctl', ['bootstrap', domainTarget, plistPath], { stdio: 'pipe' });
  } else {
    execFileSyncImpl('launchctl', ['load', '-w', plistPath], { stdio: 'pipe' });
  }

  return { installed: true, dryRun: false, plistPath, plist };
}

function uninstallSchedule({
  plistPath = DEFAULT_PLIST_PATH,
  execFileSyncImpl = execFileSync,
  platform = process.platform
} = {}) {
  if (platform !== 'darwin') {
    throw new Error('uninstall-schedule is only supported on macOS (launchd).');
  }

  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (uid !== null) {
    try {
      execFileSyncImpl('launchctl', ['bootout', `gui/${uid}`, plistPath], { stdio: 'ignore' });
    } catch {
      // ignore if not loaded
    }
  }

  const existed = fs.existsSync(plistPath);
  if (existed) {
    fs.rmSync(plistPath, { force: true });
  }
  return { uninstalled: true, existed, plistPath };
}

module.exports = {
  DEFAULT_LABEL,
  DEFAULT_PLIST_PATH,
  DEFAULT_STATE_DIR,
  parseNightlyTime,
  buildLaunchdPlist,
  installSchedule,
  uninstallSchedule
};
