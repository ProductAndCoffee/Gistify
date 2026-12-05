// ============================================================
// Gistify v2 — Popup Script
// Consent gate → live 5-step progress → safe DOM summary view
// ============================================================

const STEP_ICONS = {
  pending: '○',
  running: '◌',
  done: '✓',
  skipped: '–',
  error: '✕'
};

let currentPreview = null;

function showView(viewId) {
  const views = ['setup-view', 'blocked-view', 'confirm-view', 'progress-view'];
  for (const id of views) {
    document.getElementById(id).style.display = id === viewId ? 'flex' : 'none';
  }
}

async function loadPreview() {
  const preview = await browser.runtime.sendMessage({ action: 'getPreview' });
  currentPreview = preview;

  const privateBadge = document.getElementById('private-badge');
  privateBadge.style.display = preview.tab && preview.tab.incognito ? 'inline-block' : 'none';

  if (!preview.configured) {
    document.getElementById('setup-text').textContent =
      `Configure the following in Settings to get started: ${preview.missingConfig.join(', ')}.`;
    showView('setup-view');
    return;
  }

  if (!preview.allowed) {
    document.getElementById('blocked-text').textContent =
      preview.blockedReason || 'This page cannot be summarized.';
    showView('blocked-view');
    return;
  }

  // If there is already a running or completed operation for this exact tab URL, show it
  if (preview.operation) {
    showView('progress-view');
    updateUI(preview.operation);
    return;
  }

  // Populate consent gate preview
  document.getElementById('preview-title').textContent = preview.tab.title || 'Untitled';
  document.getElementById('preview-domain').textContent = preview.tab.domain;
  document.getElementById('preview-provider').textContent = preview.provider.name;
  document.getElementById('preview-repo').textContent = `GitHub: ${preview.repoDisplay}`;

  const topicSelect = document.getElementById('topic-override');
  topicSelect.innerHTML = '';
  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  autoOpt.textContent = 'Auto-classify with AI';
  topicSelect.appendChild(autoOpt);

  for (const topic of preview.topics || DEFAULT_TOPICS) {
    const opt = document.createElement('option');
    opt.value = topic;
    opt.textContent = topic;
    topicSelect.appendChild(opt);
  }

  const permWarn = document.getElementById('permission-warning');
  const startBtn = document.getElementById('start-summarize');
  if (!preview.hasHostPermissions) {
    permWarn.style.display = 'flex';
    startBtn.disabled = true;
  } else {
    permWarn.style.display = 'none';
    startBtn.disabled = false;
  }

  showView('confirm-view');
}

function startSummarization({ allowFallback = false } = {}) {
  const topicOverride = document.getElementById('topic-override').value || '';
  document.getElementById('error-section').style.display = 'none';
  document.getElementById('summary-section').style.display = 'none';
  showView('progress-view');

  browser.runtime.sendMessage({
    action: 'summarize',
    topicOverride,
    allowFallback
  });
}

function updateUI(operation) {
  for (const [stepName, stepData] of Object.entries(operation.steps || {})) {
    const stepEl = document.querySelector(`.step[data-step="${stepName}"]`);
    if (!stepEl) continue;

    stepEl.className = `step ${stepData.status}`;
    const indicator = stepEl.querySelector('.step-indicator');
    indicator.textContent = STEP_ICONS[stepData.status] || '○';

    const noteEl = stepEl.querySelector('.step-note');
    noteEl.textContent = stepData.note || '';
  }

  if (operation.summary) {
    renderSummary(operation.summary, operation.githubUrl);
  }

  const errorSection = document.getElementById('error-section');
  if (operation.error) {
    document.getElementById('error-message').textContent = operation.error;
    document.getElementById('retry-fallback-btn').style.display = operation.needsFallback
      ? 'inline-flex'
      : 'none';
    errorSection.style.display = 'flex';
  } else {
    errorSection.style.display = 'none';
  }
}

function appendListSection(container, heading, items) {
  if (!Array.isArray(items) || items.length === 0) return;

  const h3 = document.createElement('h3');
  h3.textContent = heading;
  container.appendChild(h3);

  const ul = document.createElement('ul');
  for (const item of items) {
    const li = document.createElement('li');
    li.textContent = item;
    ul.appendChild(li);
  }
  container.appendChild(ul);
}

function renderSummary(summary, githubUrl) {
  const section = document.getElementById('summary-section');
  const content = document.getElementById('summary-content');
  const tagsEl = document.getElementById('summary-tags');
  const topicEl = document.getElementById('summary-topic');
  const githubLink = document.getElementById('github-link');

  topicEl.textContent = summary.topic || 'other';

  content.innerHTML = '';
  if (summary.summary) {
    const p = document.createElement('p');
    p.textContent = summary.summary;
    content.appendChild(p);
  }

  appendListSection(content, 'Key Insights', summary.key_insights);
  appendListSection(content, 'Notable Opinions', summary.notable_opinions);
  appendListSection(content, 'Highlights', summary.highlights);

  tagsEl.innerHTML = '';
  if (Array.isArray(summary.tags)) {
    for (const tag of summary.tags) {
      const el = document.createElement('span');
      el.className = 'tag';
      el.textContent = `#${tag.replace(/^#/, '')}`;
      tagsEl.appendChild(el);
    }
  }

  if (githubUrl && /^https:\/\/github\.com\//.test(githubUrl)) {
    githubLink.href = githubUrl;
    githubLink.style.display = 'inline-flex';
  } else {
    githubLink.style.display = 'none';
  }

  section.style.display = 'flex';
}

// --------------- Event Listeners ---------------

document.addEventListener('DOMContentLoaded', () => {
  loadPreview().catch((err) => {
    document.getElementById('blocked-text').textContent =
      err && err.message ? err.message : 'Unable to initialize Gistify.';
    showView('blocked-view');
  });

  document.getElementById('open-settings').addEventListener('click', () => {
    browser.runtime.openOptionsPage();
  });

  document.getElementById('settings-link').addEventListener('click', (e) => {
    e.preventDefault();
    browser.runtime.openOptionsPage();
  });

  document.getElementById('grant-permissions').addEventListener('click', async () => {
    if (!currentPreview || !currentPreview.requiredOrigins) return;
    const granted = await browser.permissions.request({
      origins: currentPreview.requiredOrigins
    });
    if (granted) {
      await loadPreview();
    }
  });

  document.getElementById('start-summarize').addEventListener('click', () => {
    startSummarization({ allowFallback: false });
  });

  document.getElementById('retry-fallback-btn').addEventListener('click', () => {
    startSummarization({ allowFallback: true });
  });

  document.getElementById('retry-btn').addEventListener('click', async () => {
    await browser.runtime.sendMessage({ action: 'resetTab' });
    await loadPreview();
  });

  document.getElementById('resummarize-btn').addEventListener('click', async () => {
    await browser.runtime.sendMessage({ action: 'resetTab' });
    await loadPreview();
  });
});

browser.runtime.onMessage.addListener((message) => {
  if (
    message &&
    message.action === 'progress' &&
    currentPreview &&
    currentPreview.tab &&
    message.tabId === currentPreview.tab.id
  ) {
    showView('progress-view');
    updateUI(message.operation);
  }
});
