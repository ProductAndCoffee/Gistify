// ============================================================
// Gistify Configuration — Single Source of Truth
// Shared by background.js, popup.js, options.js, and unit tests.
// ============================================================

const PROVIDERS = {
  gemini: {
    name: 'Gemini 3.5 Flash (Google)',
    label: 'Gemini 3.5 Flash (Google — Free)',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    origin: 'https://generativelanguage.googleapis.com/*',
    model: 'gemini-3.5-flash',
    keyPlaceholder: 'AI...',
    keyHelp: {
      text: 'Get your free key at',
      linkText: 'aistudio.google.com',
      linkUrl: 'https://aistudio.google.com/apikey'
    }
  },
  groq: {
    name: 'Llama 3.1 8B (Groq)',
    label: 'Llama 3.1 8B (Groq — Free)',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    origin: 'https://api.groq.com/*',
    model: 'llama-3.1-8b-instant',
    keyPlaceholder: 'gsk_...',
    keyHelp: {
      text: 'Get your free key at',
      linkText: 'console.groq.com',
      linkUrl: 'https://console.groq.com/keys'
    }
  },
  openai: {
    name: 'GPT-4o-mini (OpenAI)',
    label: 'GPT-4o-mini (OpenAI)',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    origin: 'https://api.openai.com/*',
    model: 'gpt-4o-mini',
    keyPlaceholder: 'sk-...',
    keyHelp: {
      text: 'Get your key at',
      linkText: 'platform.openai.com',
      linkUrl: 'https://platform.openai.com/api-keys'
    }
  }
};

const DEFAULT_PROVIDER = 'gemini';

const DEFAULT_TOPICS = [
  'ai',
  'engineering',
  'product',
  'finance',
  'science',
  'design',
  'culture',
  'other'
];

const GITHUB_ORIGIN = 'https://api.github.com/*';
const GITHUB_CONFIG_PATH = 'gistify.config.json';
const GITHUB_INDEX_PATH = 'INDEX.md';

function normalizeTopics(raw) {
  const list = Array.isArray(raw)
    ? raw
    : String(raw || '').split(/[,\n]+/);

  const cleaned = [];
  const seen = new Set();

  for (const item of list) {
    const slug = String(item || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (slug && !seen.has(slug)) {
      seen.add(slug);
      cleaned.push(slug);
    }
  }

  if (cleaned.length === 0) {
    return [...DEFAULT_TOPICS];
  }
  if (!seen.has('other')) {
    cleaned.push('other');
  }
  return cleaned;
}

function buildSyncDefaults() {
  return {
    provider: DEFAULT_PROVIDER,
    githubOwner: '',
    githubRepo: '',
    githubBranch: 'main',
    githubBasePath: 'summaries',
    topics: [...DEFAULT_TOPICS],
    bookmarkFolder: 'Page Summaries',
    allowPrivateWindows: false
  };
}

function buildLocalDefaults() {
  const defaults = {
    githubToken: '',
    githubOwner: '',
    githubRepo: '',
    githubBranch: ''
  };
  for (const key of Object.keys(PROVIDERS)) {
    defaults[`apiKey_${key}`] = '';
  }
  return defaults;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    PROVIDERS,
    DEFAULT_PROVIDER,
    DEFAULT_TOPICS,
    GITHUB_ORIGIN,
    GITHUB_CONFIG_PATH,
    GITHUB_INDEX_PATH,
    normalizeTopics,
    buildSyncDefaults,
    buildLocalDefaults
  };
}
