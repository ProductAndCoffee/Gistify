# Changelog

All notable changes to Gistify are documented in this file.

## [2.0.0] — 2026-12-05

### Added
- **GitHub Repository Storage (`lib/github.js`):** Commits summaries directly to a private GitHub repository under `summaries/<topic>/YYYY-MM-DD-<slug>.md` with collision resolution and UTF-8 safe Base64 encoding.
- **Central LLM Index (`INDEX.md`):** Appends a 1-line Markdown table entry per saved article with optimistic concurrency retry (`409 Conflict`) for fast on-demand LLM triage.
- **Cross-Device Settings Sync (`gistify.config.json`):** Syncs non-secret preferences (provider, topics, base path, bookmark folder, private-window policy) across Firefox Desktop and Firefox for Android via the GitHub repo, complementing `browser.storage.sync` on Desktop.
- **Controlled Topic Classification:** Configurable topic list injected into the LLM prompt plus an optional topic override dropdown in the popup.
- **Security-First Controls (`lib/markdown.js`, `popup/`, `background/`):**
  - Explicit confirmation gate in the popup before any page content is extracted or sent.
  - Background-owned active tab lookup with URL protocol and private-window policy checks.
  - Opt-in safe full-page text fallback when Readability cannot parse a page.
  - Markdown sanitization (HTML tag escaping, tracking-image neutralization, `javascript:`/`data:`/`vbscript:` link stripping) and YAML frontmatter quoting.
  - Device-local secret storage (`browser.storage.local`) with a **Clear Saved Keys** button.
- **Responsive Firefox for Android Support:** `gecko_android` (`131.0+`) manifest target, responsive popup/options layouts with 44px+ touch targets, and `browser.bookmarks` feature detection.
- **Documentation & Tests:** Added `docs/PLAN.md`, `docs/TECHNO_FUNCTIONAL.md`, `archive/v1-local-downloads/README.md`, `LICENSE` (MIT), and zero-dependency Node.js unit tests in `tests/`.

### Changed
- Migrated `manifest.json` from Manifest V2 to **Manifest V3** (`action`, `scripting`, explicit `host_permissions`, CSP).
- Reordered pipeline to `extract → summarize → save to GitHub → update INDEX.md → bookmark` so failed runs never create orphaned bookmarks.
- Replaced single global operation state with per-tab state backed by `browser.storage.session`.
- Removed `downloads` permission and local Downloads folder storage (archived in `archive/v1-local-downloads/`).

## [1.0.0] — 2026-05-24
- Initial Manifest V2 Firefox Desktop prototype saving Markdown summaries to the local `Downloads/PageSummaries/` folder and bookmarking pages.
