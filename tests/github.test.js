const test = require('node:test');
const assert = require('node:assert/strict');
const gh = require('../lib/github.js');

test('UTF-8 base64 round-trip preserves emojis and non-ASCII characters', () => {
  const sample = '# Café & résumé ✨ — 日本語テスト';
  const encoded = gh.encodeBase64Utf8(sample);
  assert.equal(gh.decodeBase64Utf8(encoded), sample);
});

test('saveSummaryFile resolves filename collisions without overwriting', async () => {
  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ method: opts.method, url });
    if (opts.method === 'GET' && url.includes('2026-12-05-my-post.md')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ sha: 'abc', path: 'summaries/ai/2026-12-05-my-post.md', content: '' })
      };
    }
    if (opts.method === 'GET') {
      return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) };
    }
    return {
      ok: true,
      status: 201,
      json: async () => ({
        content: {
          path: 'summaries/ai/2026-12-05-my-post-2.md',
          html_url: 'https://github.com/u/r/blob/main/summaries/ai/2026-12-05-my-post-2.md',
          sha: 'newsha'
        }
      })
    };
  };

  const res = await gh.saveSummaryFile(
    {
      owner: 'u',
      repo: 'r',
      branch: 'main',
      basePath: 'summaries',
      topic: 'ai',
      date: '2026-12-05',
      slug: 'my-post',
      content: '# Hello',
      token: 'tok'
    },
    mockFetch
  );

  assert.equal(res.path, 'summaries/ai/2026-12-05-my-post-2.md');
  assert.equal(calls.filter(c => c.method === 'PUT').length, 1);
});

test('appendIndexRow initializes INDEX.md on 404 and retries on 409 Conflict', async () => {
  let putCount = 0;
  const mockFetch = async (url, opts) => {
    if (opts.method === 'GET') {
      if (putCount === 0) {
        return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sha: 'sha-v2',
          path: 'INDEX.md',
          content: gh.encodeBase64Utf8('# Header\n| old row |')
        })
      };
    }

    putCount += 1;
    if (putCount === 1) {
      return { ok: false, status: 409, json: async () => ({ message: 'Conflict' }) };
    }

    const body = JSON.parse(opts.body);
    assert.equal(body.sha, 'sha-v2');
    assert.ok(gh.decodeBase64Utf8(body.content).includes('| new row |'));

    return {
      ok: true,
      status: 200,
      json: async () => ({ content: { path: 'INDEX.md', html_url: 'https://github.com/u/r/blob/main/INDEX.md', sha: 'sha-v3' } })
    };
  };

  const res = await gh.appendIndexRow(
    {
      owner: 'u',
      repo: 'r',
      branch: 'main',
      header: '# Header',
      row: '| new row |',
      token: 'tok'
    },
    mockFetch
  );

  assert.equal(res.path, 'INDEX.md');
  assert.equal(putCount, 2);
});
