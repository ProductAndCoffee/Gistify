// ============================================================
// Gistify — Content Extraction Script (MV3)
// Injected on-demand into the active tab after Readability.js
// ============================================================

(function () {
  function extractSafeBodyText() {
    if (!document.body) return '';
    const clone = document.body.cloneNode(true);
    const blockedSelectors = [
      'script',
      'style',
      'noscript',
      'template',
      'input',
      'textarea',
      'select',
      'button',
      'nav',
      'footer'
    ];
    clone.querySelectorAll(blockedSelectors.join(',')).forEach(el => el.remove());
    return (clone.innerText || clone.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  }

  window.__gistifyExtract = function (allowFallback) {
    try {
      const documentClone = document.cloneNode(true);
      const article = new Readability(documentClone).parse();
      const readableText = article && article.textContent ? article.textContent.trim() : '';

      if (article && readableText.length >= 80) {
        return {
          ok: true,
          usedFallback: false,
          title: article.title || document.title || 'Untitled',
          textContent: readableText,
          excerpt: article.excerpt || '',
          byline: article.byline || '',
          siteName: article.siteName || '',
          length: readableText.length
        };
      }

      const fallbackText = extractSafeBodyText();

      if (!allowFallback) {
        return {
          ok: false,
          needsFallback: true,
          title: document.title || 'Untitled',
          fallbackLength: fallbackText.length,
          reason: 'Readability could not detect a standard article on this page. Enable full-page text fallback to summarize it anyway.'
        };
      }

      if (!fallbackText) {
        return {
          ok: false,
          needsFallback: false,
          reason: 'No readable text content was found on this page.'
        };
      }

      return {
        ok: true,
        usedFallback: true,
        title: document.title || 'Untitled',
        textContent: fallbackText,
        excerpt: '',
        byline: '',
        siteName: '',
        length: fallbackText.length
      };
    } catch (err) {
      return {
        ok: false,
        needsFallback: false,
        reason: `Content extraction failed: ${err && err.message ? err.message : 'Unknown error'}`
      };
    }
  };
})();
