// ============================================================
// Gistify Markdown — Sanitization, Schema Validation & Formatting
// Works in both Firefox WebExtension background and Node.js tests.
// ============================================================

(function (globalScope) {
  function slugify(text) {
    const slug = String(text || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\w\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '')
      .substring(0, 80)
      .replace(/-+$/, '');

    return slug || 'article';
  }

  function sanitizeBasePath(basePath) {
    const segments = String(basePath || 'summaries')
      .replace(/\\/g, '/')
      .split('/')
      .map(s => s.trim())
      .filter(s => s && s !== '.' && s !== '..')
      .map(s => s.replace(/[^a-zA-Z0-9._-]/g, '-'))
      .filter(Boolean);

    return segments.length > 0 ? segments.join('/') : 'summaries';
  }

  function sanitizeMarkdownText(text) {
    let str = String(text || '').trim();
    if (!str) return '';

    // Escape raw HTML tags to prevent downstream HTML/XSS execution
    str = str.replace(/</g, '&lt;').replace(/>/g, '&gt;');

    // Neutralize Markdown image syntax (prevents tracking pixels / remote embeds)
    str = str.replace(/!\[([^\]]*)\]\(([^)]*)\)/g, (_, alt) => {
      const cleanAlt = (alt || 'image').trim();
      return `[image: ${cleanAlt}]`;
    });

    // Neutralize dangerous link schemes (javascript:, data:, vbscript:)
    // Supports nested parentheses like javascript:alert(1)
    str = str.replace(
      /\[([^\]]+)\]\(\s*(?:javascript|data|vbscript):(?:\([^)]*\)|[^)])*\)/gi,
      '$1'
    );

    return str;
  }

  function sanitizeTableCell(text, maxLen = 180) {
    let str = sanitizeMarkdownText(text)
      .replace(/[\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\|/g, '\\|')
      .trim();

    if (maxLen && str.length > maxLen) {
      str = `${str.substring(0, maxLen - 1).trimEnd()}…`;
    }
    return str;
  }

  function parseJsonResponse(content) {
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('LLM returned an empty response.');
    }

    const candidates = [content.trim()];

    const fenceMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      candidates.push(fenceMatch[1].trim());
    }

    const objectMatch = content.match(/\{[\s\S]*\}/);
    if (objectMatch && objectMatch[0]) {
      candidates.push(objectMatch[0]);
    }

    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed;
        }
      } catch {
        // try next candidate
      }
    }

    throw new Error('Failed to parse LLM response as a JSON object.');
  }

  function toStringArray(value, maxItems = 10) {
    if (!Array.isArray(value)) return [];
    return value
      .map(item => String(item || '').trim())
      .filter(Boolean)
      .slice(0, maxItems);
  }

  function normalizeSummary(raw, options = {}) {
    const allowedTopics = Array.isArray(options.topics) && options.topics.length > 0
      ? options.topics
      : ['other'];
    const topicSet = new Set(allowedTopics);

    const rawTopic = String(raw.topic || '').trim().toLowerCase();
    const override = String(options.topicOverride || '').trim().toLowerCase();

    let resolvedTopic = 'other';
    if (override && topicSet.has(override)) {
      resolvedTopic = override;
    } else if (rawTopic && topicSet.has(rawTopic)) {
      resolvedTopic = rawTopic;
    } else if (topicSet.has('other')) {
      resolvedTopic = 'other';
    } else {
      resolvedTopic = allowedTopics[0];
    }

    const title = String(raw.title || options.fallbackTitle || 'Untitled').trim();
    const summaryText = String(raw.summary || '').trim();
    const gistRaw = String(raw.gist || '').trim()
      || summaryText.split(/(?<=[.!?])\s+/)[0]
      || title;

    const tags = toStringArray(raw.tags, 8).map(t =>
      t
        .toLowerCase()
        .replace(/^#+/, '')
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
    ).filter(Boolean);

    const uniqueTags = [...new Set(tags)];

    if (!summaryText) {
      throw new Error('LLM response is missing required "summary" field.');
    }

    return {
      title,
      topic: resolvedTopic,
      gist: gistRaw.substring(0, 180).trim(),
      tags: uniqueTags,
      summary: summaryText,
      key_insights: toStringArray(raw.key_insights, 8),
      notable_opinions: toStringArray(raw.notable_opinions, 6),
      highlights: toStringArray(raw.highlights, 8)
    };
  }

  function generateMarkdown(summary, meta = {}) {
    const date = meta.date || new Date().toISOString().split('T')[0];
    const url = String(meta.url || '');
    const providerModel = String(meta.providerModel || '');
    const safeTitle = sanitizeMarkdownText(summary.title || 'Untitled');
    const safeGist = sanitizeMarkdownText(summary.gist || '');
    const safeTopic = summary.topic || 'other';
    const tags = Array.isArray(summary.tags) ? summary.tags : [];

    const frontmatterLines = [
      '---',
      `title: ${JSON.stringify(summary.title || 'Untitled')}`,
      `url: ${JSON.stringify(url)}`,
      `date: ${JSON.stringify(date)}`,
      `topic: ${JSON.stringify(safeTopic)}`,
      'tags:'
    ];

    if (tags.length > 0) {
      for (const tag of tags) {
        frontmatterLines.push(`  - ${JSON.stringify(tag)}`);
      }
    } else {
      frontmatterLines[frontmatterLines.length - 1] = 'tags: []';
    }

    if (providerModel) {
      frontmatterLines.push(`provider: ${JSON.stringify(providerModel)}`);
    }
    frontmatterLines.push('---');

    let md = `${frontmatterLines.join('\n')}\n\n`;
    md += `# ${safeTitle}\n\n`;

    if (safeGist) {
      md += `> ${safeGist}\n\n`;
    }

    if (summary.summary) {
      md += `## Summary\n\n${sanitizeMarkdownText(summary.summary)}\n\n`;
    }

    if (summary.key_insights && summary.key_insights.length > 0) {
      md += '## Key Insights\n\n';
      for (const insight of summary.key_insights) {
        md += `- ${sanitizeMarkdownText(insight)}\n`;
      }
      md += '\n';
    }

    if (summary.notable_opinions && summary.notable_opinions.length > 0) {
      md += '## Notable Opinions\n\n';
      for (const opinion of summary.notable_opinions) {
        md += `- ${sanitizeMarkdownText(opinion)}\n`;
      }
      md += '\n';
    }

    if (summary.highlights && summary.highlights.length > 0) {
      md += '## Highlights\n\n';
      for (const highlight of summary.highlights) {
        md += `- ${sanitizeMarkdownText(highlight)}\n`;
      }
      md += '\n';
    }

    return md;
  }

  function buildIndexHeader() {
    return [
      '# Gistify Summary Index',
      '',
      '| Date | Topic | Title | Tags | Gist | File |',
      '| :--- | :--- | :--- | :--- | :--- | :--- |'
    ].join('\n');
  }

  function buildIndexRow({ date, topic, title, tags, gist, filePath }) {
    const safeDate = sanitizeTableCell(date, 20);
    const safeTopic = `\`${sanitizeTableCell(topic || 'other', 40)}\``;
    const safeTitle = sanitizeTableCell(title || 'Untitled', 100);
    const safeTags = (Array.isArray(tags) ? tags : [])
      .map(t => `\`${sanitizeTableCell(t, 30)}\``)
      .join(', ');
    const safeGist = sanitizeTableCell(gist || '', 160);
    const encodedPath = String(filePath || '')
      .split('/')
      .map(encodeURIComponent)
      .join('/');

    return `| ${safeDate} | ${safeTopic} | ${safeTitle} | ${safeTags} | ${safeGist} | [link](${encodedPath}) |`;
  }

  const api = {
    slugify,
    sanitizeBasePath,
    sanitizeMarkdownText,
    sanitizeTableCell,
    parseJsonResponse,
    normalizeSummary,
    generateMarkdown,
    buildIndexHeader,
    buildIndexRow
  };

  globalScope.GistifyMarkdown = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
