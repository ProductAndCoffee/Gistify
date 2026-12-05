// ============================================================
// Gistify GitHub Client — Contents API + INDEX.md + Remote Config
// Works in both Firefox WebExtension background and Node.js tests.
// ============================================================

(function (globalScope) {
  const GITHUB_API_BASE = 'https://api.github.com';
  const REQUEST_TIMEOUT_MS = 20000;

  function encodeBase64Utf8(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function decodeBase64Utf8(base64) {
    const cleaned = String(base64 || '').replace(/\s+/g, '');
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }

  function encodeRepoPath(path) {
    return String(path || '')
      .split('/')
      .filter(Boolean)
      .map(encodeURIComponent)
      .join('/');
  }

  async function githubFetch(url, token, options = {}, fetchImpl = fetch) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetchImpl(url, {
        ...options,
        signal: controller.signal,
        headers: {
          'Accept': 'application/vnd.github+json',
          'Authorization': `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers || {})
        }
      });
      return response;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('GitHub API request timed out.');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function parseErrorMessage(response) {
    try {
      const data = await response.json();
      if (data && data.message) return data.message;
    } catch {
      // ignore parse failure
    }
    return `HTTP ${response.status}`;
  }

  async function testConnection({ owner, repo, branch, token }, fetchImpl = fetch) {
    if (!owner || !repo || !token) {
      throw new Error('GitHub owner, repository, and token are required.');
    }

    const repoUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const repoResp = await githubFetch(repoUrl, token, { method: 'GET' }, fetchImpl);
    if (!repoResp.ok) {
      const msg = await parseErrorMessage(repoResp);
      throw new Error(`GitHub repo check failed (${repoResp.status}): ${msg}`);
    }

    const repoData = await repoResp.json();
    const targetBranch = branch || repoData.default_branch || 'main';

    const branchUrl = `${repoUrl}/branches/${encodeURIComponent(targetBranch)}`;
    const branchResp = await githubFetch(branchUrl, token, { method: 'GET' }, fetchImpl);
    if (!branchResp.ok && branchResp.status !== 404) {
      const msg = await parseErrorMessage(branchResp);
      throw new Error(`GitHub branch check failed (${branchResp.status}): ${msg}`);
    }

    return {
      ok: true,
      fullName: repoData.full_name,
      isPrivate: Boolean(repoData.private),
      branch: targetBranch,
      branchExists: branchResp.ok,
      canPush: repoData.permissions ? Boolean(repoData.permissions.push) : true
    };
  }

  async function getFile({ owner, repo, branch, path, token }, fetchImpl = fetch) {
    const encodedPath = encodeRepoPath(path);
    const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`;
    const response = await githubFetch(url, token, { method: 'GET' }, fetchImpl);

    if (response.status === 404) {
      return { exists: false };
    }

    if (!response.ok) {
      const msg = await parseErrorMessage(response);
      throw new Error(`GitHub read failed for ${path} (${response.status}): ${msg}`);
    }

    const data = await response.json();
    return {
      exists: true,
      sha: data.sha,
      path: data.path,
      htmlUrl: data.html_url || '',
      content: data.content ? decodeBase64Utf8(data.content) : ''
    };
  }

  async function putFile({ owner, repo, branch, path, content, message, sha, token }, fetchImpl = fetch) {
    const encodedPath = encodeRepoPath(path);
    const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`;

    const body = {
      message,
      content: encodeBase64Utf8(content),
      branch
    };
    if (sha) {
      body.sha = sha;
    }

    const response = await githubFetch(
      url,
      token,
      { method: 'PUT', body: JSON.stringify(body) },
      fetchImpl
    );

    if (response.status === 409) {
      return { conflict: true, status: 409 };
    }

    if (!response.ok) {
      const msg = await parseErrorMessage(response);
      throw new Error(`GitHub commit failed for ${path} (${response.status}): ${msg}`);
    }

    const data = await response.json();
    return {
      conflict: false,
      status: response.status,
      path: data.content ? data.content.path : path,
      htmlUrl: data.content ? data.content.html_url : '',
      sha: data.content ? data.content.sha : ''
    };
  }

  async function saveSummaryFile(
    { owner, repo, branch, basePath, topic, date, slug, content, token },
    fetchImpl = fetch
  ) {
    const folder = `${basePath}/${topic}`;
    let candidatePath = `${folder}/${date}-${slug}.md`;

    // Resolve filename collisions cleanly without overwriting existing summaries
    for (let attempt = 1; attempt <= 10; attempt++) {
      const existing = await getFile(
        { owner, repo, branch, path: candidatePath, token },
        fetchImpl
      );
      if (!existing.exists) {
        break;
      }
      candidatePath = `${folder}/${date}-${slug}-${attempt + 1}.md`;
    }

    const result = await putFile(
      {
        owner,
        repo,
        branch,
        path: candidatePath,
        content,
        message: `gistify: add ${topic}/${slug}`,
        token
      },
      fetchImpl
    );

    if (result.conflict) {
      const fallbackPath = `${folder}/${date}-${slug}-${Date.now().toString(36)}.md`;
      const retry = await putFile(
        {
          owner,
          repo,
          branch,
          path: fallbackPath,
          content,
          message: `gistify: add ${topic}/${slug}`,
          token
        },
        fetchImpl
      );
      if (retry.conflict) {
        throw new Error('Could not commit summary due to repeated path conflict.');
      }
      return { path: retry.path, htmlUrl: retry.htmlUrl };
    }

    return { path: result.path, htmlUrl: result.htmlUrl };
  }

  async function appendIndexRow(
    { owner, repo, branch, indexPath = 'INDEX.md', header, row, token, maxRetries = 3 },
    fetchImpl = fetch
  ) {
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const existing = await getFile(
        { owner, repo, branch, path: indexPath, token },
        fetchImpl
      );

      let nextContent;
      if (!existing.exists) {
        nextContent = `${header}\n${row}\n`;
      } else {
        const trimmed = existing.content.replace(/\s+$/, '');
        nextContent = `${trimmed}\n${row}\n`;
      }

      const result = await putFile(
        {
          owner,
          repo,
          branch,
          path: indexPath,
          content: nextContent,
          message: 'gistify: update INDEX.md',
          sha: existing.exists ? existing.sha : undefined,
          token
        },
        fetchImpl
      );

      if (!result.conflict) {
        return { path: result.path, htmlUrl: result.htmlUrl };
      }

      // Brief backoff before refetching latest SHA on 409 Conflict
      await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
    }

    throw new Error('Failed to update INDEX.md after concurrent modification retries.');
  }

  async function pullRemoteConfig(
    { owner, repo, branch, configPath = 'gistify.config.json', token },
    fetchImpl = fetch
  ) {
    const existing = await getFile(
      { owner, repo, branch, path: configPath, token },
      fetchImpl
    );
    if (!existing.exists) {
      return null;
    }
    try {
      const parsed = JSON.parse(existing.content);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  async function pushRemoteConfig(
    { owner, repo, branch, configPath = 'gistify.config.json', config, token, maxRetries = 3 },
    fetchImpl = fetch
  ) {
    const serialized = `${JSON.stringify(config, null, 2)}\n`;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const existing = await getFile(
        { owner, repo, branch, path: configPath, token },
        fetchImpl
      );

      const result = await putFile(
        {
          owner,
          repo,
          branch,
          path: configPath,
          content: serialized,
          message: 'gistify: sync preferences',
          sha: existing.exists ? existing.sha : undefined,
          token
        },
        fetchImpl
      );

      if (!result.conflict) {
        return { ok: true, path: result.path };
      }
      await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
    }

    throw new Error('Failed to sync gistify.config.json due to concurrent conflicts.');
  }

  const api = {
    encodeBase64Utf8,
    decodeBase64Utf8,
    testConnection,
    getFile,
    putFile,
    saveSummaryFile,
    appendIndexRow,
    pullRemoteConfig,
    pushRemoteConfig
  };

  globalScope.GistifyGitHub = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
