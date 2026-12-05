const test = require('node:test');
const assert = require('node:assert/strict');
const md = require('../lib/markdown.js');

test('slugify handles punctuation, accents, and empty inputs safely', () => {
  assert.equal(md.slugify('Hello, World! — Café 2026'), 'hello-world-cafe-2026');
  assert.equal(md.slugify('!!!   ???'), 'article');
  assert.equal(md.slugify(''), 'article');
});

test('sanitizeBasePath removes path traversal segments', () => {
  assert.equal(md.sanitizeBasePath('../../etc/passwd'), 'etc/passwd');
  assert.equal(md.sanitizeBasePath('/summaries/notes/'), 'summaries/notes');
  assert.equal(md.sanitizeBasePath('..'), 'summaries');
});

test('sanitizeMarkdownText neutralizes HTML, tracking images, and javascript links', () => {
  assert.equal(
    md.sanitizeMarkdownText('<script>alert(1)</script>'),
    '&lt;script&gt;alert(1)&lt;/script&gt;'
  );
  assert.equal(
    md.sanitizeMarkdownText('See ![pixel](https://evil.example/track.png) here'),
    'See [image: pixel] here'
  );
  assert.equal(
    md.sanitizeMarkdownText('Click [here](javascript:alert(1)) now'),
    'Click here now'
  );
});

test('parseJsonResponse handles raw, fenced, and embedded JSON objects', () => {
  assert.deepEqual(md.parseJsonResponse('{"title":"A"}'), { title: 'A' });
  assert.deepEqual(md.parseJsonResponse('```json\n{"title":"B"}\n```'), { title: 'B' });
  assert.deepEqual(md.parseJsonResponse('Sure! Here is JSON: {"title":"C"} Thanks'), { title: 'C' });
  assert.throws(() => md.parseJsonResponse('not json at all'));
});

test('normalizeSummary enforces topic allowlist and override', () => {
  const topics = ['ai', 'engineering', 'other'];

  const autoValid = md.normalizeSummary(
    { title: 'Test', topic: 'AI', summary: 'Great article.', tags: ['#LLM', 'Web Dev'] },
    { topics }
  );
  assert.equal(autoValid.topic, 'ai');
  assert.deepEqual(autoValid.tags, ['llm', 'web-dev']);

  const autoFallback = md.normalizeSummary(
    { title: 'Test', topic: 'unknown-topic', summary: 'Great article.' },
    { topics }
  );
  assert.equal(autoFallback.topic, 'other');

  const overridden = md.normalizeSummary(
    { title: 'Test', topic: 'ai', summary: 'Great article.' },
    { topics, topicOverride: 'engineering' }
  );
  assert.equal(overridden.topic, 'engineering');
});

test('generateMarkdown produces quoted YAML frontmatter and sanitized body', () => {
  const output = md.generateMarkdown(
    {
      title: 'Title: with "quotes"',
      topic: 'engineering',
      gist: 'Short takeaway <img src=x onerror=alert(1)>',
      tags: ['postgres'],
      summary: 'Summary body with [bad](javascript:alert(1)).',
      key_insights: ['Insight 1'],
      notable_opinions: [],
      highlights: ['Highlight 1']
    },
    { url: 'https://example.com/post', date: '2026-12-05', providerModel: 'gemini-3.5-flash' }
  );

  assert.match(output, /^---\n/);
  assert.match(output, /title: "Title: with \\"quotes\\""/);
  assert.match(output, /topic: "engineering"/);
  assert.ok(!output.includes('<img'));
  assert.ok(!output.includes('javascript:alert'));
});

test('buildIndexRow escapes pipes and collapses newlines', () => {
  const row = md.buildIndexRow({
    date: '2026-12-05',
    topic: 'ai',
    title: 'A | B\nTitle',
    tags: ['rag', 'llm'],
    gist: 'Line 1\nLine 2 | Extra',
    filePath: 'summaries/ai/2026-12-05-a-b-title.md'
  });

  assert.ok(row.includes('A \\| B Title'));
  assert.ok(row.includes('Line 1 Line 2 \\| Extra'));
  assert.ok(!row.includes('\n'));
});
