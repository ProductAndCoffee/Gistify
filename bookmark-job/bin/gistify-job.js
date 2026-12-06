#!/usr/bin/env node
'use strict';

const { USAGE, parseCliArgs } = require('../lib/cli-args.js');
const { DEFAULT_CONFIG_PATH, loadConfig } = require('../lib/config.js');
const { runBookmarkJob } = require('../lib/runner.js');
const { runDismissCommand, runRetryCommand } = require('../lib/commands.js');
const { installSchedule, uninstallSchedule } = require('../lib/schedule.js');

async function main() {
  let cliArgs;
  try {
    cliArgs = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n\n${USAGE}`);
    process.exit(2);
  }

  if (cliArgs.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  try {
    if (cliArgs.command === 'install-schedule') {
      const res = installSchedule({
        configPath: cliArgs.configPath || DEFAULT_CONFIG_PATH,
        intervalHours: cliArgs.intervalHours || 4,
        nightly: cliArgs.nightly,
        dryRun: cliArgs.dryRun
      });
      if (res.dryRun) {
        process.stdout.write(res.plist);
      } else {
        process.stdout.write(`Installed and loaded launchd agent at ${res.plistPath}\n`);
      }
      return;
    }

    if (cliArgs.command === 'uninstall-schedule') {
      const res = uninstallSchedule();
      process.stdout.write(
        res.existed
          ? `Unloaded and removed ${res.plistPath}\n`
          : `No launchd plist found at ${res.plistPath}\n`
      );
      return;
    }

    if (cliArgs.command === 'dismiss') {
      const config = loadConfig(cliArgs.configPath, { dryRun: true });
      if (!config.repoPath) {
        throw new Error('repoPath is required in config.json to update MISSED.md.');
      }
      const res = runDismissCommand({ config, url: cliArgs.targetUrl });
      process.stdout.write(`Dismissed ${res.key} (git: ${res.gitStatus})\n`);
      return;
    }

    if (cliArgs.command === 'retry') {
      const config = loadConfig(cliArgs.configPath, { dryRun: false });
      const res = await runRetryCommand({ config, url: cliArgs.targetUrl });
      if (res.ok) {
        process.stdout.write(`Saved ${res.key} -> ${res.summaryPath} (${res.tier}, git: ${res.gitStatus})\n`);
      } else {
        process.stderr.write(`Retry failed for ${res.key}: ${res.reason} (git: ${res.gitStatus})\n`);
        process.exit(1);
      }
      return;
    }

    const config = loadConfig(cliArgs.configPath, { dryRun: cliArgs.dryRun });
    await runBookmarkJob({ config, cliArgs });
  } catch (err) {
    process.stderr.write(`Error: ${err && err.message ? err.message : String(err)}\n`);
    process.exit(1);
  }
}

main();
