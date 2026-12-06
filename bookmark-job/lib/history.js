'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { resolveTimeWindow } = require('./cli-args.js');

const SWIFT_DATE_OFFSET_MS = Date.UTC(2001, 0, 1);

function appDataDirectory() {
  return process.env.GISTIFY_APP_DATA_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'Gistify');
}

function swiftDate(date) {
  return (date.getTime() - SWIFT_DATE_OFFSET_MS) / 1000;
}

function writeRunJSON(directory, fileName, value) {
  const output = path.join(directory, fileName);
  const temporary = output + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(temporary, output);
}

function openRun(directory) {
  return {
    setProgress: progress => writeRunJSON(directory, 'progress.json', progress),
    shouldStop: () => fs.existsSync(path.join(directory, 'stop'))
  };
}

function resultStatus(result) {
  if (result.error) return 'failed';
  if (result.stopped) return 'stopped';
  if (result.offline) return 'offline';
  if (result.skippedLocked) return 'busy';
  if (result.stats?.gitStatus.includes('failed')) return 'warning';
  return 'completed';
}

function recordResult(record, result) {
  record.stats = result.stats;
  record.jobLog = result.logPath;
}

async function runRecordedCLI({ cliArgs, loadConfig, runJob, root = appDataDirectory(), now = new Date(),
  warn = message => process.stderr.write(message + '\n') }) {
  const id = randomUUID().toUpperCase();
  const directory = path.join(root, 'Runs', id);
  const consolePath = path.join(directory, 'console.log');
  const record = {
    id,
    createdAt: swiftDate(now),
    trigger: cliArgs.trigger || 'manual',
    source: 'cli',
    kind: cliArgs.command,
    options: { all: Boolean(cliArgs.all), referenceTime: swiftDate(now) },
    dryRun: Boolean(cliArgs.dryRun),
    status: 'running',
    workerPID: process.pid
  };
  const save = () => writeRunJSON(directory, 'run.json', record);
  let warned = false;
  function reportWriteError(error) {
    if (warned) return;
    warned = true;
    warn(`[WARN] Could not write app run history: ${error.message}`);
  }

  let config;
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(consolePath, '', { mode: 0o600 });
    save();
  } catch (error) {
    reportWriteError(error);
    config = loadConfig();
    return runJob({ config, cliArgs, windowReferenceTime: now });
  }

  function observe(write) {
    try {
      write();
    } catch (error) {
      reportWriteError(error);
    }
  }

  function safeMessage(error) {
    const message = String(error.message || error);
    return config?.apiKey ? message.replaceAll(config.apiKey, '[redacted]') : message;
  }

  const channel = openRun(directory);
  let lastLine;
  function append(line) {
    observe(() => fs.appendFileSync(consolePath, line + '\n'));
    lastLine = line;
  }

  try {
    config = loadConfig();
    record.windowLabel = cliArgs.command === 'retry'
      ? 'Retry one bookmark'
      : resolveTimeWindow(cliArgs, config.lookbackDays, now).label;
    observe(save);
    const result = await runJob({
      config,
      cliArgs,
      windowReferenceTime: now,
      shouldStop: channel.shouldStop,
      onProgress: progress => observe(() => channel.setProgress(progress)),
      onLog: append,
      runId: id
    });

    record.status = resultStatus(result);
    recordResult(record, result);
    if (result.error) record.note = safeMessage(result.error);
    if (record.status === 'offline') record.note = 'The provider could not be reached.';
    if (record.status === 'busy') record.note = 'Another run already holds the bookmark job lock.';
    if (record.status === 'warning') record.note = result.stats.gitStatus;
    return result;
  } catch (error) {
    record.status = 'failed';
    record.note = safeMessage(error);
    if (error.runResult) recordResult(record, error.runResult);
    const line = '[ERROR] ' + record.note;
    if (lastLine !== line) append(line);
    throw error;
  } finally {
    record.endedAt = swiftDate(new Date());
    observe(save);
  }
}

module.exports = {
  openRun,
  runRecordedCLI,
  writeRunJSON
};
