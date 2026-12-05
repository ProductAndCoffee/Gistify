# Gistify v2 — Techno-Functional Documentation

**Target Platforms:** Firefox Desktop (macOS, Windows, Linux) & Firefox for Android  
**Storage Backend:** Private GitHub Repository (Markdown + YAML Frontmatter + `INDEX.md`)  
**Extension Standard:** Firefox WebExtension Manifest V3  

---

# Part 1: Functional Specification

## 1.1 Product Purpose
Gistify lets a user capture any interesting web page in one deliberate click from Firefox (desktop or Android). It extracts the article text, generates a structured AI summary, classifies it by topic and tags, commits the Markdown note into a personal private GitHub repository, updates a central index for fast LLM ingestion, and bookmarks the page in Firefox.

## 1.2 User Journeys

### Journey A: Initial Setup (Once per Device + Repo-Backed Settings Sync)
1. User installs Gistify from Mozilla Add-ons (AMO). With **Firefox Sync** enabled (Add-ons + Bookmarks), subsequent **Desktop** devices receive the extension and bookmarks automatically; on **Firefox for Android**, the user installs Gistify once from AMO (it auto-updates thereafter).
2. User opens **Extension Settings**:
   - Selects an LLM provider (Gemini, Groq, OpenAI) and enters the provider API key.
   - Enters GitHub repository details (`owner`, `repo`, `branch`) and a **fine-grained Personal Access Token (PAT)** scoped only to that repository (`Contents: Read and write`).
   - Clicks **Test Connection** to verify GitHub access; if `gistify.config.json` already exists in the repo, Gistify automatically pulls the shared topic list, base path, and preferences.
   - Optionally customizes the **Topic List** (e.g., `ai`, `engineering`, `product`, `finance`, `science`, `design`, `other`) and **Bookmark Folder** (default: `Page Summaries`); saving pushes updated preferences to `gistify.config.json` (and `browser.storage.sync` on Desktop).
3. On any additional Desktop or Android device, entering the repo + tokens automatically syncs all non-secret preferences from `gistify.config.json`.

### Journey B: Capturing a Web Page (Desktop & Android)
1. User reads an interesting article and taps the **Gistify** toolbar/menu icon.
2. **Confirmation View** appears immediately (no network call yet):
   - Displays page title, domain, private-window badge (if applicable), configured LLM provider, and target GitHub repo.
   - Offers an optional **Topic Override** dropdown (default: `Auto-classify`).
   - If Readability detects the page is not a standard article, displays a toggle to opt into full visible page text extraction.
3. User clicks **Summarize & Save**.
4. Live 5-step progress indicator updates in real time:
   1. `Extract` — Parses clean article text.
   2. `Summarize` — Calls configured LLM provider for structured JSON + topic classification.
   3. `Save to GitHub` — Commits `summaries/<topic>/YYYY-MM-DD-<slug>.md`.
   4. `Update Index` — Appends a 1-line entry to `INDEX.md`.
   5. `Bookmark` — Saves URL to the synced Firefox bookmark folder on **Desktop** (skipped if already present); on **Firefox for Android**, where `browser.bookmarks` is unsupported, marks the step as `Skipped (Desktop only)` while preserving the URL in `.md` frontmatter and `INDEX.md`.
5. The rendered summary, assigned topic, tags, and a direct link to the committed GitHub file appear in the popup.

### Journey C: On-Demand LLM Ingestion & Retrieval
Because all summaries live as plain Markdown in a single GitHub repository:
- **Fast Triage:** Feed `INDEX.md` to any LLM (ChatGPT, Claude, Gemini, local CLI, or GitHub MCP server) and ask it to find relevant articles by topic, tag, or 1-line gist.
- **Deep Dive:** Load only the matching `summaries/<topic>/*.md` files into the LLM context window for synthesis, Q&A, or comparison.
- **Human Browsing:** Browse by topic folder on GitHub web/mobile, or clone locally into Obsidian / VS Code.

---

## 1.3 Repository Layout & File Formats

### Target GitHub Repository Structure
```text
<private-summaries-repo>/
├── gistify.config.json       # Shared non-secret settings (Desktop + Android sync)
├── INDEX.md                  # Lightweight 1-line-per-article index for LLM triage
└── summaries/
    ├── ai/
    │   └── 2026-12-05-attention-is-all-you-need.md
    ├── engineering/
    │   └── 2026-12-05-postgres-indexing-deep-dive.md
    └── other/
        └── ...
```

### Summary File Format (`summaries/<topic>/YYYY-MM-DD-<slug>.md`)
```markdown
---
title: "Postgres Indexing Deep Dive"
url: "https://example.com/postgres-indexing"
date: "2026-12-05"
topic: "engineering"
tags:
  - postgres
  - databases
  - performance
provider: "gemini-3.5-flash"
---

# Postgres Indexing Deep Dive

> One-line gist: Practical trade-offs between B-Tree, GIN, and BRIN indexes for high-write workloads.

## Summary

Concise 2–4 sentence synthesis of the article's core message.

## Key Insights

- Insight 1
- Insight 2

## Notable Opinions

- Opinion 1

## Highlights

- Highlight 1
```

### Central Index Format (`INDEX.md`)
A compact Markdown table at the repository root so an LLM can scan hundreds of saved articles in a few thousand tokens:

```markdown
# Gistify Summary Index

| Date | Topic | Title | Tags | Gist | File |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 2026-12-05 | `engineering` | Postgres Indexing Deep Dive | `postgres`, `databases`, `performance` | Practical trade-offs between B-Tree, GIN, and BRIN indexes. | [link](summaries/engineering/2026-12-05-postgres-indexing-deep-dive.md) |
```

---

## 1.4 Configuration & Sync Matrix

> **Firefox for Android note:** `browser.storage.sync` does not sync with Mozilla accounts on Firefox for Android (Mozilla bug 1625257). Non-secret preferences are therefore persisted in `gistify.config.json` in the GitHub repo root as the universal Desktop + Android sync layer, mirrored to `browser.storage.sync` for Desktop convenience.

| Setting | Storage Area | Synced Across Devices? | Default Value |
| :--- | :--- | :--- | :--- |
| `provider` | `gistify.config.json` + `storage.sync` | Yes (Desktop + Android) | `gemini` |
| `githubBasePath` | `gistify.config.json` + `storage.sync` | Yes (Desktop + Android) | `summaries` |
| `topics` | `gistify.config.json` + `storage.sync` | Yes (Desktop + Android) | `["ai", "engineering", "product", "finance", "science", "design", "other"]` |
| `bookmarkFolder` | `gistify.config.json` + `storage.sync` | Yes (Desktop only; API N/A on Android) | `Page Summaries` |
| `allowPrivateWindows` | `gistify.config.json` + `storage.sync` | Yes (Desktop + Android) | `false` |
| `githubOwner` / `githubRepo` / `githubBranch` | `storage.sync` (Desktop) + `storage.local` | Desktop auto-sync; entered once on Android | `""` / `""` / `main` |
| `apiKey_<provider>` | `browser.storage.local` | No (device-only) | `""` |
| `githubToken` | `browser.storage.local` | No (device-only) | `""` |

---

# Part 2: Technical Architecture

## 2.1 System Flow

```mermaid
flowchart TD
    U["User taps Gistify icon (Desktop / Android)"] --> P["popup/popup.js"]
    P -->|"getPreview"| BG["background/background.js"]
    BG -->|"tabs.query + URL check"| TAB["Active Tab"]
    BG -->|"preview metadata"| P
    U -->|"Clicks Summarize (+ optional topic)"| P
    P -->|"summarize"| BG
    BG -->|"scripting.executeScript"| EX["Readability.js + content/extract.js"]
    EX -->|"article text"| BG
    BG -->|"POST chat/completions"| LLM["LLM Provider API"]
    LLM -->|"Structured JSON"| BG
    BG -->|"Sanitize + YAML + Markdown"| GH["lib/github.js"]
    GH -->|"PUT summary .md"| GHAPI["GitHub Contents API"]
    GH -->|"GET + PUT INDEX.md (retry on 409)"| GHAPI
    BG -->|"bookmarks.create (Desktop only, feature-detected)"| BM["Firefox Synced Bookmarks"]
    BG -->|"progress events"| P
```

## 2.2 Target Codebase Structure
```text
llm-firefox-plugin/
├── manifest.json             # Manifest V3 (gecko + gecko_android)
├── config/
│   └── providers.js          # Single source of truth for LLM providers & defaults
├── background/
│   └── background.js         # Orchestrator, per-tab state, bookmarks, message router
├── content/
│   └── extract.js            # Readability extraction + opt-in fallback
├── lib/
│   ├── Readability.js        # Mozilla Readability (bundled)
│   ├── github.js             # GitHub Contents API client + INDEX.md updater
│   └── markdown.js           # Sanitizer, YAML frontmatter, slugify, Markdown builder
├── popup/
│   ├── popup.html
│   ├── popup.css             # Responsive (Desktop popup + Android sheet)
│   └── popup.js              # Confirmation gate + live step renderer
├── options/
│   ├── options.html
│   ├── options.css           # Responsive settings UI
│   └── options.js            # Sync/local split + GitHub connection test
├── tests/                    # Automated unit tests (Node/Vitest)
├── docs/
│   ├── PLAN.md
│   └── TECHNO_FUNCTIONAL.md
└── archive/
    └── v1-local-downloads/   # Archived v1 local-downloads docs & security review
```

## 2.3 Manifest V3 Specification (Firefox Desktop + Android)
Key changes from v1's Manifest V2:
- `"manifest_version": 3`
- `"action"` replaces `"browser_action"`.
- `"permissions"`: `["activeTab", "scripting", "bookmarks", "storage"]` (`downloads` removed; `browser.bookmarks` is feature-detected at runtime so Android skips bookmarking cleanly).
- `"host_permissions"`: explicit HTTPS origins for configured LLM endpoints plus `"https://api.github.com/*"` (granted on install in Firefox 127+; verified at runtime with `permissions.contains()` in case the user revokes access).
- `"background"`: `{ "scripts": ["config/providers.js", "lib/markdown.js", "lib/github.js", "background/background.js"] }` (Firefox MV3 non-persistent event page, persisting active operation state in `browser.storage.session`).
- `"browser_specific_settings"`:
  ```json
  {
    "gecko": {
      "id": "gistify@<owner-domain>",
      "strict_min_version": "131.0"
    },
    "gecko_android": {
      "strict_min_version": "131.0"
    }
  }
  ```
  *(Minimum version `131.0` ensures full `browser.storage.session` support on both Firefox Desktop and Firefox for Android.)*
- `"content_security_policy"`: `{ "extension_pages": "script-src 'self'; object-src 'none';" }`.

## 2.4 Runtime Message Protocol

| Message `action` | Direction | Payload | Purpose |
| :--- | :--- | :--- | :--- |
| `getPreview` | Popup → Background | `{}` | Queries active tab in background, validates URL/private policy, returns tab title, domain, provider, repo, and existing operation state if any. |
| `summarize` | Popup → Background | `{ topicOverride?: string, allowFallback?: boolean }` | Triggers the 5-step pipeline for the currently active tab. |
| `progress` | Background → Popup | `{ tabId, operation }` | Streams step transitions (`pending \| running \| done \| error`), summary result, GitHub URL, or error message. |
| `testGithub` | Options → Background | `{ owner, repo, branch, token }` | Calls `GET /repos/{owner}/{repo}` to validate repository existence and token permissions. |

## 2.5 LLM Prompt & JSON Schema Contract

The system prompt injects the user's configured `topics` array and requires strict JSON output:

```json
{
  "title": "Concise descriptive title",
  "topic": "one value from the configured topics list (fallback: 'other')",
  "gist": "Single-sentence summary (max 160 chars) for INDEX.md",
  "tags": ["lowercase-tag-1", "lowercase-tag-2", "lowercase-tag-3"],
  "summary": "2–4 sentence comprehensive paragraph",
  "key_insights": ["insight 1", "insight 2"],
  "notable_opinions": ["opinion 1"],
  "highlights": ["highlight 1", "highlight 2"]
}
```

**Validation rules in `background.js`:**
- Enforce a `45s` `AbortController` timeout on `fetch`.
- Validate `data?.choices?.[0]?.message?.content` before parsing.
- Coerce/validate parsed fields: if `topic` is not in the configured `topics` allowlist (or if `topicOverride` was selected by the user), resolve deterministically to `topicOverride || 'other'`.
- Truncate `gist` to 180 characters and strip newlines/pipe characters (`|`) so `INDEX.md` table formatting cannot break.

## 2.6 GitHub Contents API Integration (`lib/github.js`)

All requests use:
- `Accept: application/vnd.github+json`
- `Authorization: Bearer <githubToken>`
- `X-GitHub-Api-Version: 2022-11-28`

### 1. Committing the Summary File
- **Path:** `${basePath}/${topic}/${YYYY-MM-DD}-${slug}.md` (with `slug` falling back to `article` if empty after sanitization).
- **Encoding:** UTF-8 safe Base64 (`TextEncoder` → binary string → `btoa`).
- **Collision Handling:** Check if file exists (`GET /repos/{owner}/{repo}/contents/{path}?ref={branch}`). If `200 OK`, append a short suffix (`-2`, `-3`, or 4-char hash) before `PUT`.
- **Commit Message:** `gistify: add ${topic}/${slug}`

### 2. Updating `INDEX.md` (Optimistic Concurrency)
1. `GET /repos/{owner}/{repo}/contents/INDEX.md?ref={branch}`.
   - If `404 Not Found`: initialize with the table header + new row (no `sha`).
   - If `200 OK`: decode `content`, append the new row, keep `sha`.
2. `PUT /repos/{owner}/{repo}/contents/INDEX.md` with updated Base64 `content` and `sha`.
3. If GitHub responds with `409 Conflict` (another device updated `INDEX.md` concurrently), wait 500ms and retry from step 1 (up to 3 retries).

## 2.7 Security & Privacy Controls

1. **Consent Gate:** No page text leaves the browser until the user explicitly clicks **Summarize & Save**.
2. **URL & Private-Window Guards:** Background script rejects `about:`, `moz-extension:`, `file:`, `chrome:`, and `resource:` URLs; blocks private windows unless `allowPrivateWindows` is explicitly enabled.
3. **Markdown Sanitization (`lib/markdown.js`):**
   - Escape raw HTML tags (`<`, `>`) in all LLM-generated fields.
   - Neutralize `javascript:` / `data:` links and external Markdown image embeds (`![alt](url)` → escaped text) to prevent tracking pixels or downstream viewer XSS.
   - Safely quote all YAML frontmatter strings (`JSON.stringify`) to prevent YAML injection.
4. **Secret Hygiene:**
   - LLM API keys and GitHub PAT remain in `browser.storage.local` (never synced to cloud).
   - Recommend a **fine-grained GitHub PAT** scoped to **one single private repository** with only `Contents: Read and write`.
   - Provide a **Clear All Keys** button in Settings.
5. **Safe Bookmarking:** Bookmarks are created only after the GitHub commit succeeds, preventing orphaned bookmarks on API failures.

## 2.8 Cross-Device Distribution & Verification

| Platform | Installation Method | Sync & Capability Notes |
| :--- | :--- | :--- |
| **Firefox Desktop** | Install signed `.xpi` from AMO (listed or unlisted) | Listed add-ons + bookmarks + `storage.sync` auto-sync via Firefox Account. Full `browser.bookmarks` support. |
| **Firefox for Android** | Install once from AMO (enabled by `gecko_android`, auto-updates thereafter) | Non-secret settings sync via `gistify.config.json` in GitHub (since `storage.sync` is local-only on Android); `browser.bookmarks` is unsupported and skipped cleanly; enter API key & GitHub PAT once. |

### Verification Commands (Local Dev)
- Lint package: `web-ext lint`
- Desktop test: `web-ext run`
- Android test (with USB debugging): `web-ext run -t firefox-android --adb-device <device-id>`
- Build distributable `.zip` for AMO: `web-ext build`
