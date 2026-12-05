# Gistify v2 — Updated Implementation Plan

## 1. Objective & Scope

Transform **Gistify** from a desktop-only, local-downloads Manifest V2 prototype into a cross-device **Firefox Desktop + Firefox for Android** WebExtension that:

1. Extracts and summarizes interesting web pages on demand using a user-configured LLM provider (BYOK).
2. Classifies each summary into a controlled **topic folder** with structured **YAML frontmatter** and free-form **tags**.
3. Commits the Markdown summary and updates a lightweight **`INDEX.md`** inside a **private GitHub repository** for universal sync and on-demand LLM ingestion.
4. Bookmarks the summarized page into a Firefox-synced bookmark folder on Desktop (gracefully skipped on Firefox for Android where the `bookmarks` WebExtension API is unsupported, while the URL remains saved in the `.md` frontmatter and `INDEX.md`).
5. Distributes cleanly across all user devices via **Mozilla Add-ons (AMO)** (auto-synced across Desktop via Firefox Sync; installed once from AMO on Android with automatic updates).

### Out of Scope
- Non-Firefox browsers (Chrome, Edge, Safari) and iOS.
- Self-hosted backend servers or paid cloud databases.
- Local filesystem downloads as the primary storage mechanism (deprecated from v1).

---

## 2. Phased Roadmap

### Phase 1 — Manifest V3 & Cross-Device Foundation
- Migrate `manifest.json` from Manifest V2 to **Manifest V3**:
  - Replace `browser_action` with `action`.
  - Replace `browser.tabs.executeScript` with `browser.scripting.executeScript` (`scripting` permission).
  - Remove `downloads` permission; add minimal explicit `host_permissions` for the configured LLM API origins and `https://api.github.com/*`.
  - Add `browser_specific_settings.gecko` and `browser_specific_settings.gecko_android` with `strict_min_version: "131.0"` (required for `browser.storage.session` on Android).
  - Add explicit `content_security_policy.extension_pages` and runtime `permissions.contains()` checks for `host_permissions` in case a user revokes them.
- Split settings storage:
  - **GitHub `gistify.config.json` (Primary cross-device sync)** + **`browser.storage.sync` (Desktop sync)**: Selected provider, GitHub base path, topic list, bookmark folder name, private-window policy. Because `browser.storage.sync` does not sync on Firefox for Android (Mozilla bug 1625257), storing non-secret preferences in `gistify.config.json` in the repo root ensures Desktop and Android stay in sync.
  - **`browser.storage.local`**: Sensitive credentials (LLM API keys, GitHub fine-grained PAT) and repo coordinates (`owner`, `repo`, `branch`) — entered once per device, with a "Clear saved keys" action.
- Fix single-source-of-truth drift: load `config/providers.js` in `popup/popup.html` as well as `options/options.html` and background so provider keys are never hardcoded in `popup/popup.js`.

### Phase 2 — Security-First Pipeline & Robust State Management
Carry forward key controls from the archived v1 security review:
- **Explicit Consent Gate:** Opening the popup previews the active tab (title, domain, selected provider, target GitHub repo, private-window indicator) and waits for the user to click **Summarize** (with an optional topic override).
- **Background-Owned Tab Lookup:** Background script queries the active tab itself rather than trusting tab metadata sent from the popup; blocks `about:`, `moz-extension:`, `file:`, and internal browser URLs.
- **Per-Tab Operation State:** Replace the single global `currentOperation` with a `Map<tabId, OperationState>` so multiple tabs can be summarized independently and users can retry failed runs cleanly.
- **Controlled Fallback Extraction:** Run Readability first; if Readability cannot parse the page, prompt the user before falling back to `document.body.innerText`.
- **Resilient LLM Calls:** Add `AbortController` timeouts (e.g., 45s), strict JSON schema validation for required fields, and clear error reporting.
- **Safe Pipeline Ordering:** Execute `extract → summarize → commit to GitHub → update INDEX.md → bookmark` so failed runs never create orphaned bookmarks.

### Phase 3 — GitHub Repository Storage & Topic Classification
- **Controlled Topic Taxonomy:**
  - Provide a customizable list of default topics in settings (e.g., `ai`, `engineering`, `product`, `finance`, `science`, `design`, `culture`, `other`).
  - Pass the allowed topic list in the LLM system prompt so the model selects exactly one `topic` (falling back to `other` if invalid) plus 3–5 lowercase `tags`.
- **Sanitized, LLM-Ready Markdown Output:**
  - Generate YAML frontmatter (`title`, `url`, `date`, `topic`, `tags`, `provider`).
  - Sanitize LLM output before writing (strip/escape raw HTML tags, neutralize `javascript:` links and external tracking images `![...](...)`).
- **GitHub Contents API Integration (`lib/github.js`):**
  - Save each summary to `summaries/<topic>/YYYY-MM-DD-<slug>.md` via `PUT /repos/{owner}/{repo}/contents/{path}`.
  - Handle filename collisions cleanly (append short hash or counter if path exists).
  - Append a single-line record to `INDEX.md` at the repo root (`GET` current SHA + content → append row → `PUT` with optimistic concurrency retry on `409 Conflict`).
  - Add a **Test GitHub Connection** button in `options/` that verifies repo access/token permissions and offers a **Sync Settings from Repo** (`gistify.config.json`) action.

### Phase 4 — Firefox for Android & Responsive UI
- Make `popup/popup.html` + `popup.css` and `options/options.html` + `options.css` fully responsive:
  - Avoid fixed desktop pixel widths (`width: 100%; max-width: 420px`) so the popup renders cleanly inside Firefox for Android's full-sheet extension view.
  - Ensure 44px+ touch targets for buttons, topic selector, and toggles.
- Verify Android-specific behavior:
  - `activeTab` grant on toolbar/menu tap.
  - Feature-detect `if (browser.bookmarks)` in `background.js` so Desktop creates synced bookmarks while Android cleanly marks the bookmark step as `Skipped (not supported on Android)` instead of throwing.
  - Pull `gistify.config.json` on setup/settings save so topic lists stay identical between Desktop and Android.

### Phase 5 — Testing, Packaging & AMO Distribution
- Add lightweight automated tests (Node test runner / Vitest) covering:
  - `parseJsonResponse` and schema validation.
  - Markdown sanitization (XSS/injection payloads).
  - `slugify` and path safety (empty slugs, unicode, path traversal).
  - GitHub API client (base64 UTF-8 encoding, collision handling, `409` retry for `INDEX.md`).
- Add `LICENSE` (MIT) to match `README.md`.
- Validate with `web-ext lint` and test on both Firefox Desktop and Firefox for Android (via `web-ext run -t firefox-android`).
- Submit signed package to **Mozilla Add-ons (AMO)**:
  - **Listed** (recommended for automatic installation via Firefox Sync across devices) or **Unlisted** (self-distributed signed `.xpi`).

---

## 3. Key Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| Concurrent saves from two devices collide on `INDEX.md` | GitHub API returns `409 Conflict` | Implement automatic fetch-merge-retry (up to 3 attempts) on `409` for `INDEX.md`. |
| Over-scoped GitHub token | Security exposure if device is compromised | Document and recommend a **fine-grained PAT** scoped strictly to a single private repo with `Contents: Read and write` only. |
| MV3 background event page / service worker suspension | In-flight state lost if background unloads | Use Firefox MV3 non-persistent event page (`background.scripts`) and persist active operation status in `browser.storage.session`. |
| `browser.bookmarks` unsupported on Firefox for Android | Bookmark step would crash on mobile | Feature-detect `if (browser.bookmarks)`; create synced bookmarks on Desktop and gracefully mark as `Skipped` on Android (URL is still saved in `.md` + `INDEX.md`). |
| `browser.storage.sync` does not sync on Firefox for Android | Topic list drifts between Desktop and Android | Sync non-secret preferences via `gistify.config.json` in the GitHub repo root alongside `browser.storage.sync`. |
| Malicious page prompt injection | Harmful Markdown/HTML committed to repo | Sanitize all LLM text fields before Markdown assembly and require explicit user confirmation before summarizing. |

---

## 4. Definition of Done (v2.0)

- [x] Extension migrated to Manifest V3 (`gecko` + `gecko_android` `131.0+`) with explicit `host_permissions` and CSP.
- [x] Clicking the extension shows a confirmation preview; clicking **Summarize & Save** extracts, summarizes, commits to `summaries/<topic>/YYYY-MM-DD-slug.md`, updates `INDEX.md`, and creates a synced bookmark on Desktop (or skips cleanly on Android).
- [x] Non-secret settings sync across Desktop and Android via `gistify.config.json` (plus `browser.storage.sync` on Desktop).
- [x] Automated unit tests pass (`node --test tests/*.test.js` — 12/12 passing) for parsing, sanitization, slugification, manifest validation, and GitHub API conflict handling.
- [ ] Manual end-to-end verification on Firefox Desktop and Firefox for Android (`web-ext lint` + `web-ext run`).
- [ ] Signed via AMO and installed permanently on Desktop and Android.
