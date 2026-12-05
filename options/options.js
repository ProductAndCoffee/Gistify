// ============================================================
// Gistify v2 — Options Script
// Splits non-secret prefs (storage.sync + gistify.config.json)
// from device-only secrets (storage.local).
// ============================================================

function buildProviderSelect() {
  const select = document.getElementById('provider');
  for (const [key, provider] of Object.entries(PROVIDERS)) {
    const option = document.createElement('option');
    option.value = key;
    option.textContent = provider.label || provider.name;
    select.appendChild(option);
  }
}

function attachToggle(button, input) {
  button.addEventListener('click', () => {
    if (input.type === 'password') {
      input.type = 'text';
      button.textContent = '🙈';
    } else {
      input.type = 'password';
      button.textContent = '👁';
    }
  });
}

function buildApiKeyFields() {
  const container = document.getElementById('api-key-fields');
  for (const [key, provider] of Object.entries(PROVIDERS)) {
    const fieldId = `apiKey_${key}`;
    const providerLabel = provider.name.split('(')[0].trim();

    const field = document.createElement('div');
    field.className = 'field api-key-field';
    field.dataset.provider = key;
    field.style.display = 'none';

    const label = document.createElement('label');
    label.htmlFor = fieldId;
    label.textContent = `${providerLabel} API Key`;
    field.appendChild(label);

    const inputGroup = document.createElement('div');
    inputGroup.className = 'input-group';

    const input = document.createElement('input');
    input.type = 'password';
    input.id = fieldId;
    input.name = fieldId;
    input.placeholder = provider.keyPlaceholder || '';
    input.autocomplete = 'off';
    inputGroup.appendChild(input);

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'btn-toggle-vis';
    toggleBtn.title = 'Toggle visibility';
    toggleBtn.textContent = '👁';
    attachToggle(toggleBtn, input);
    inputGroup.appendChild(toggleBtn);
    field.appendChild(inputGroup);

    if (provider.keyHelp) {
      const small = document.createElement('small');
      small.textContent = `Stored locally on this device only. ${provider.keyHelp.text} `;
      const link = document.createElement('a');
      link.href = provider.keyHelp.linkUrl;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = provider.keyHelp.linkText;
      small.appendChild(link);
      field.appendChild(small);
    }

    container.appendChild(field);
  }
}

function updateApiKeyVisibility(provider) {
  document.querySelectorAll('.api-key-field').forEach(el => {
    el.style.display = el.dataset.provider === provider ? 'block' : 'none';
  });
}

function showGithubBanner(text, isError = false) {
  const banner = document.getElementById('github-status');
  banner.textContent = text;
  banner.className = `status-banner ${isError ? 'err' : 'ok'}`;
  banner.style.display = 'block';
}

function showSaveToast(text) {
  const status = document.getElementById('save-status');
  status.textContent = text;
  status.classList.add('visible');
  setTimeout(() => status.classList.remove('visible'), 3000);
}

function applySharedPreferencesToForm(prefs) {
  if (prefs.provider && PROVIDERS[prefs.provider]) {
    document.getElementById('provider').value = prefs.provider;
    updateApiKeyVisibility(prefs.provider);
  }
  if (prefs.githubBasePath) {
    document.getElementById('githubBasePath').value = prefs.githubBasePath;
  }
  if (prefs.topics) {
    document.getElementById('topics').value = normalizeTopics(prefs.topics).join(', ');
  }
  if (prefs.bookmarkFolder) {
    document.getElementById('bookmarkFolder').value = prefs.bookmarkFolder;
  }
  if (typeof prefs.allowPrivateWindows === 'boolean') {
    document.getElementById('allowPrivateWindows').checked = prefs.allowPrivateWindows;
  }
}

function readGithubPayload() {
  return {
    owner: document.getElementById('githubOwner').value.trim(),
    repo: document.getElementById('githubRepo').value.trim(),
    branch: document.getElementById('githubBranch').value.trim() || 'main',
    token: document.getElementById('githubToken').value.trim()
  };
}

document.addEventListener('DOMContentLoaded', async () => {
  buildProviderSelect();
  buildApiKeyFields();
  attachToggle(
    document.getElementById('toggle-gh-token'),
    document.getElementById('githubToken')
  );

  const [syncData, localData] = await Promise.all([
    browser.storage.sync.get(buildSyncDefaults()),
    browser.storage.local.get(buildLocalDefaults())
  ]);

  applySharedPreferencesToForm(syncData);

  document.getElementById('githubOwner').value = localData.githubOwner || syncData.githubOwner || '';
  document.getElementById('githubRepo').value = localData.githubRepo || syncData.githubRepo || '';
  document.getElementById('githubBranch').value = localData.githubBranch || syncData.githubBranch || 'main';
  document.getElementById('githubToken').value = localData.githubToken || '';

  for (const key of Object.keys(PROVIDERS)) {
    const input = document.getElementById(`apiKey_${key}`);
    if (input) input.value = localData[`apiKey_${key}`] || '';
  }

  document.getElementById('provider').addEventListener('change', (e) => {
    updateApiKeyVisibility(e.target.value);
  });

  // Test GitHub connection
  document.getElementById('test-github-btn').addEventListener('click', async () => {
    const payload = readGithubPayload();
    if (!payload.owner || !payload.repo || !payload.token) {
      showGithubBanner('Enter GitHub owner, repository name, and token first.', true);
      return;
    }

    showGithubBanner('Testing GitHub connection…', false);
    try {
      const res = await browser.runtime.sendMessage({ action: 'testGithub', payload });
      const visibility = res.isPrivate ? 'private' : 'public';
      const branchNote = res.branchExists ? `branch "${res.branch}" ready` : `branch "${res.branch}" will be created on first commit`;
      const configNote = res.hasRemoteConfig ? ' • Found gistify.config.json (click "Pull Settings from Repo" to apply)' : '';
      showGithubBanner(`✓ Connected to ${res.fullName} (${visibility}, ${branchNote})${configNote}`, false);
    } catch (err) {
      showGithubBanner(`✕ ${err && err.message ? err.message : 'Connection failed'}`, true);
    }
  });

  // Pull shared settings from gistify.config.json
  document.getElementById('pull-config-btn').addEventListener('click', async () => {
    const payload = readGithubPayload();
    if (!payload.owner || !payload.repo || !payload.token) {
      showGithubBanner('Enter GitHub owner, repository name, and token first.', true);
      return;
    }

    showGithubBanner('Pulling gistify.config.json…', false);
    try {
      const res = await browser.runtime.sendMessage({ action: 'pullConfig', payload });
      if (!res.found) {
        showGithubBanner('No gistify.config.json found in this repo yet. Save settings to create one.', true);
        return;
      }
      applySharedPreferencesToForm(res.config);
      showGithubBanner('✓ Pulled topics and preferences from gistify.config.json', false);
    } catch (err) {
      showGithubBanner(`✕ ${err && err.message ? err.message : 'Pull failed'}`, true);
    }
  });

  // Clear all saved local secrets
  document.getElementById('clear-keys-btn').addEventListener('click', async () => {
    const cleared = { githubToken: '' };
    document.getElementById('githubToken').value = '';
    for (const key of Object.keys(PROVIDERS)) {
      cleared[`apiKey_${key}`] = '';
      const input = document.getElementById(`apiKey_${key}`);
      if (input) input.value = '';
    }
    await browser.storage.local.set(cleared);
    showSaveToast('✓ Cleared all saved API keys & GitHub token');
  });

  // Save settings
  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    const gh = readGithubPayload();
    const topics = normalizeTopics(document.getElementById('topics').value);
    document.getElementById('topics').value = topics.join(', ');

    const syncPayload = {
      provider: document.getElementById('provider').value,
      githubOwner: gh.owner,
      githubRepo: gh.repo,
      githubBranch: gh.branch,
      githubBasePath: document.getElementById('githubBasePath').value.trim() || 'summaries',
      topics,
      bookmarkFolder: document.getElementById('bookmarkFolder').value.trim() || 'Page Summaries',
      allowPrivateWindows: document.getElementById('allowPrivateWindows').checked
    };

    const localPayload = {
      githubOwner: gh.owner,
      githubRepo: gh.repo,
      githubBranch: gh.branch,
      githubToken: gh.token
    };

    for (const key of Object.keys(PROVIDERS)) {
      const input = document.getElementById(`apiKey_${key}`);
      localPayload[`apiKey_${key}`] = input ? input.value.trim() : '';
    }

    await Promise.all([
      browser.storage.sync.set(syncPayload),
      browser.storage.local.set(localPayload)
    ]);

    // If GitHub repo + token are configured, also push gistify.config.json for Android sync
    if (gh.owner && gh.repo && gh.token) {
      try {
        await browser.runtime.sendMessage({
          action: 'pushConfig',
          payload: {
            ...gh,
            ...syncPayload
          }
        });
        showSaveToast('✓ Settings saved & synced to GitHub');
        return;
      } catch (err) {
        showSaveToast('✓ Settings saved locally (GitHub config sync failed)');
        showGithubBanner(`Note: gistify.config.json sync failed: ${err && err.message ? err.message : 'Unknown error'}`, true);
        return;
      }
    }

    showSaveToast('✓ Settings saved');
  });
});
