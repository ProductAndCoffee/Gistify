'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseCliArgs } = require('../lib/cli-args.js');
const { loadConfig } = require('../lib/config.js');
const { openRun, writeRunJSON } = require('../lib/history.js');
const { runBookmarkJob } = require('../lib/runner.js');
const { summarizeArticle } = require('../lib/summarize.js');

async function main() {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const { apiKey, configPath, runDir, args, referenceTimeMs, testProvider, testModel } = input;
  const detail = error => String(error.message || error).split(apiKey || '\u0000').join('[redacted]');

  try {
    if (testProvider) {
      await summarizeArticle({
        providerKey: testProvider,
        model: testModel,
        apiKey,
        topics: ['other'],
        textContent: 'The Moon orbits Earth. This sample is used to verify that the configured model can return a valid summary.'
      });
      return;
    }

    const channel = openRun(runDir);
    const result = await runBookmarkJob({
      config: loadConfig(configPath, { apiKey }),
      cliArgs: parseCliArgs(args),
      windowReferenceTime: Number.isFinite(referenceTimeMs) ? new Date(referenceTimeMs) : undefined,
      shouldStop: channel.shouldStop,
      onProgress: channel.setProgress,
      runId: path.basename(runDir)
    });
    writeRunJSON(runDir, 'result.json', result);
  } catch (error) {
    if (runDir) writeRunJSON(runDir, 'result.json', { ...error.runResult, error: detail(error) });
    process.stderr.write(detail(error) + '\n');
    process.exitCode = 1;
  }
}

main().catch(error => {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
});
