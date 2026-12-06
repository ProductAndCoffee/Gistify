'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  PROVIDERS,
  DEFAULT_PROVIDER,
  normalizeTopics
} = require('../../config/providers.js');
const GistifyMarkdown = require('../../lib/markdown.js');

const DEFAULT_CONFIG_DIR = path.join(os.homedir(), '.config', 'gistify-job');
const DEFAULT_CONFIG_PATH = path.join(DEFAULT_CONFIG_DIR, 'config.json');
const DEFAULT_STATE_PATH = path.join(DEFAULT_CONFIG_DIR, 'state.json');
const DEFAULT_LOG_DIR = path.join(os.homedir(), '.local', 'state', 'gistify-job', 'runs');

const DEFAULT_IGNORE_DOMAINS = [
  'localhost',
  'github.com',
  'youtube.com',
  'docs.google.com'
];

function expandHome(inputPath) {
  if (!inputPath || typeof inputPath !== 'string') return '';
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

function loadConfig(configPathArg, { dryRun = false, apiKey = undefined } = {}) {
  const configPath = expandHome(configPathArg || DEFAULT_CONFIG_PATH);

  if (!fs.existsSync(configPath)) {
    throw new Error(
      `Config file not found at ${configPath}. Create it based on docs/BOOKMARK_JOB_APPROACH.md (Section 6).`
    );
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to parse config JSON at ${configPath}: ${err.message}`);
  }

  const providerKey = PROVIDERS[raw.provider] ? raw.provider : DEFAULT_PROVIDER;
  const lookbackDays = Number(raw.lookbackDays) > 0 ? Number(raw.lookbackDays) : 14;
  const logRetentionDays = Number(raw.logRetentionDays) > 0 ? Number(raw.logRetentionDays) : 30;

  const config = {
    configPath,
    firefoxProfilePath: expandHome(raw.firefoxProfilePath || ''),
    bookmarkFolder: raw.bookmarkFolder === undefined ? 'Digest' : String(raw.bookmarkFolder || '').trim(),
    lookbackDays,
    ignoreDomains: Array.isArray(raw.ignoreDomains)
      ? raw.ignoreDomains.map(d => String(d || '').trim().toLowerCase()).filter(Boolean)
      : [...DEFAULT_IGNORE_DOMAINS],
    repoPath: expandHome(raw.repoPath || ''),
    basePath: GistifyMarkdown.sanitizeBasePath(raw.basePath || 'summaries'),
    provider: providerKey,
    model: String(raw.model || '').trim() || PROVIDERS[providerKey].model,
    apiKey: String(apiKey ?? raw.apiKey ?? '').trim(),
    topics: normalizeTopics(raw.topics),
    fallbackReader: String(raw.fallbackReader || 'none').trim(),
    logRetentionDays,
    notifyOnActivity: raw.notifyOnActivity !== undefined ? Boolean(raw.notifyOnActivity) : true,
    statePath: expandHome(raw.statePath || DEFAULT_STATE_PATH),
    logDir: expandHome(raw.logDir || DEFAULT_LOG_DIR)
  };

  const missing = [];
  if (!config.firefoxProfilePath) missing.push('firefoxProfilePath');
  if (!dryRun) {
    if (!config.repoPath) missing.push('repoPath');
    if (!config.apiKey) missing.push('apiKey');
  }

  if (missing.length > 0) {
    throw new Error(`Missing required config fields in ${configPath}: ${missing.join(', ')}`);
  }

  return config;
}

module.exports = {
  DEFAULT_CONFIG_DIR,
  DEFAULT_CONFIG_PATH,
  DEFAULT_STATE_PATH,
  DEFAULT_LOG_DIR,
  DEFAULT_IGNORE_DOMAINS,
  expandHome,
  loadConfig
};
