# Background Bookmark Summarizer — Approach Document

## 1. Objective & Design Principles

Build an **unintrusive local background job** on macOS that watches Firefox bookmarks (including mobile bookmarks synced via Firefox Sync), extracts article content, generates structured AI summaries, and commits them to a private Git repository.

### Guiding Principles
1. **Zero change to browsing habits:** Bookmark normally (`Cmd+D` on Desktop or the star icon on Firefox for Android). No extension clicks required.
2. **Idempotent & catch-up safe:** Never rely on a strict "today-only" query. If the Mac is asleep for days or Firefox Sync lags, the next run catches up automatically without duplicating work.
3. **Fail-open with clear miss visibility:** A single paywalled or bot-blocked link must never halt the batch. Misses are recorded in a clean, human-readable `MISSED.md` inside the summaries repo so nothing silently disappears.
4. **Simple local infrastructure:** No cloud servers, no OAuth sync hacks, no browser extension packaging. Plain local SQLite read + local `git` + macOS `launchd`.
5. **Format-compatible with Gistify:** Produces the exact same `summaries/<topic>/YYYY-MM-DD-slug.md` frontmatter and `INDEX.md` structure as the Firefox extension, so both tools can share the same knowledge-base repo seamlessly.

---

## 2. High-Level Architecture

```mermaid
flowchart TD
    A["macOS launchd<br/>(every 4-6h or nightly)"] --> B["Acquire lock & check network"]
    B --> C["Snapshot Firefox places.sqlite<br/>(+ -wal / -shm to /tmp)"]
    C --> D["Query bookmarks in lookback window<br/>(folder or all - ignore list)"]
    D --> E{"In state.json<br/>as done / permanent-fail?"}
    E -- Yes --> F["Skip"]
    E -- No --> G["Tier 1: HTTP fetch + Readability"]
    G --> H{"Valid article<br/>(>= 200 words)?"}
    H -- No --> I["Tier 2 (optional): Reader fallback"]
    I --> J{"Valid article?"}
    H -- Yes --> K["Summarize & classify via LLM"]
    J -- Yes --> K
    J -- No --> L["Record miss in state.json<br/>& update MISSED.md"]
    K --> M["Write summary .md<br/>& update INDEX.md"]
    M --> N["git commit & push<br/>(single batch commit)"]
    L --> N
    N --> O["macOS notification<br/>(only if saved or missed > 0)"]
```

---

## 3. Core Components

### 3.1 Reading Firefox Bookmarks Safely
Firefox stores bookmarks in SQLite at:
`~/Library/Application Support/Firefox/Profiles/<profile>/places.sqlite`

* **Safe snapshot copy:** While Firefox is running, recent bookmarks may live in the write-ahead log (`places.sqlite-wal`). Before querying, copy `places.sqlite`, `places.sqlite-wal`, and `places.sqlite-shm` (if present) into a temporary directory and open the copy in read-only mode. This prevents SQLite lock errors and guarantees recently added bookmarks are visible.
* **Query shape:** Join `moz_bookmarks` (`type = 1`) with `moz_places` on `fk = moz_places.id`. Firefox records both `dateAdded` (creation time) and `lastModified` (last edit/move time) on every bookmark in **microseconds** since Unix epoch (UTC), and preserves `dateAdded` across Firefox Sync.
* **Scoping (to avoid summarizing junk):**
  * **Recommended default:** Filter to a specific bookmark folder (e.g., `Digest` or `Gistify`) so only intentional reading links are summarized.
  * **Alternative (all bookmarks):** Scan all bookmarks added within the selected time window, filtered through a small ignore list (e.g., `localhost`, `about:`, `file:`, `*.pdf`, YouTube, Google Docs, GitHub repos/PRs).
* **Lookback window & selectable time period:**
  * **Scheduled default:** Query the last **14 days** (`lookbackDays: 14`) rather than "only today". Combined with `state.json`, this automatically absorbs laptop sleep, travel, and Firefox Android Sync delays.
  * **On-demand CLI time range:** Support running the job manually for any selectable time period via CLI flags:
    * `--days <N>` — bookmarks created in the last `N` days (e.g., `--days 7`, `--days 30`).
    * `--since <YYYY-MM-DD>` and optional `--until <YYYY-MM-DD>` — bookmarks where `dateAdded` falls within an explicit date range (inclusive, in local timezone).
    * `--today` — shorthand for `--since <today>`.
    * `--all` — ignore time cutoff and scan all bookmarks in scope (useful for initial backfill).
    * `--dry-run` — list matching bookmarks that would be processed without calling the LLM or committing.
    * `--force` — reprocess URLs even if they are already marked `done` in `state.json`.

### 3.2 State & Idempotency (`state.json`)
Store a lightweight state file locally (e.g., `~/.config/gistify-job/state.json`) keyed by normalized URL (stripping tracking params like `utm_*` and URL fragments):

```json
{
  "https://example.com/post": {
    "bookmarkId": 412,
    "title": "Example Post",
    "dateAdded": "2026-12-05T10:15:00Z",
    "status": "done",
    "summaryPath": "summaries/engineering/2026-12-05-example-post.md",
    "attempts": 1,
    "lastAttemptAt": "2026-12-05T22:00:12Z"
  },
  "https://paywalled.example/article": {
    "bookmarkId": 415,
    "title": "Paid Article",
    "dateAdded": "2026-12-05T14:30:00Z",
    "status": "failed",
    "reason": "403 Forbidden (Cloudflare / Paywall)",
    "attempts": 1,
    "retryable": false,
    "lastAttemptAt": "2026-12-05T22:00:19Z"
  }
}
```

* **Statuses:** `done`, `retry`, `failed`, `skipped`, `dismissed`.
* **No duplicate work:** Any URL marked `done`, `failed` (`retryable: false`), `skipped`, or `dismissed` is ignored on future runs.

### 3.3 Two-Tier Content Extraction
Web fetching outside the browser is the main source of failures. Keep it simple and fail fast:

1. **Tier 1 — Direct HTTP + Readability (fast, zero-browser):**
   * Fetch with a 15–20s timeout, standard browser-like `User-Agent`, and `Accept: text/html`.
   * Reject non-HTML content (`application/pdf`, images, binary) immediately as `skipped` / `Non-HTML`.
   * Parse with `@mozilla/readability` (Node.js + `linkedom`) or `trafilatura` (Python).
2. **Tier 2 — Optional Fallback (only when Tier 1 returns 403/429 or < 200 words):**
   * Configurable fallback (off by default or opt-in), such as a lightweight reader endpoint (e.g., `https://r.jina.ai/<url>`) or an optional local Playwright fetch for JS-rendered SPAs.
3. **Quality Gate:**
   * If extracted text is still under ~200 words or matches common block/login boilerplate ("Enable JavaScript", "Just a moment...", "Sign in to continue"), **do not call the LLM**. Mark it as a miss so you don't waste tokens summarizing an error page.

### 3.4 Summarization & Git Storage
* **Reuse existing format:** Reuse the prompt, topic list, Markdown template, and `INDEX.md` updater from [config/providers.js](file:///Users/v1/My%20Projects%202025/Code/llm-firefox-plugin/config/providers.js) and [lib/markdown.js](file:///Users/v1/My%20Projects%202025/Code/llm-firefox-plugin/lib/markdown.js) if implemented in Node.js.
* **Local `git` workflow (no GitHub API boilerplate):**
  1. `git pull --rebase --autostash` at the start of the run.
  2. Write all new `summaries/<topic>/YYYY-MM-DD-slug.md` files, update `INDEX.md`, and regenerate `MISSED.md`.
  3. Create a single clean commit per run (e.g., `chore: summarize 4 bookmarks (1 missed)`) and `git push`.
  4. If `git push` fails (e.g., offline), keep the local commit and retry push on the next run.

---

## 4. Scheduling & Reliability (`launchd`)

Use a macOS **LaunchAgent** (`~/Library/LaunchAgents/com.gistify.bookmark-job.plist`) instead of `cron`:

* **Wake-from-sleep catch-up:** `launchd` automatically triggers missed `StartCalendarInterval` jobs once the Mac wakes up.
* **Cadence:** Either once nightly (e.g., `22:00`) or every 4–6 hours (`StartInterval: 14400`). Running every few hours ensures bookmarks synced from Firefox for Android are processed soon after you open your laptop.
* **Guardrails:**
  * **Lockfile (`run.lock`):** Prevents two overlapping runs if a batch takes longer than expected; clears stale locks older than 30 minutes.
  * **Connectivity check:** Quickly checks network availability before starting; if offline, exits cleanly (`0`) and lets the next interval handle it.

---

## 5. Catching & Recovering Misses

To keep misses visible without creating notification fatigue:

### 5.1 `MISSED.md` in the Summaries Repo
Regenerated from `state.json` on every run and committed alongside `INDEX.md`:

```markdown
# Missed Bookmarks

Bookmarks that could not be fetched or summarized automatically.

| Added | Title | URL | Reason | Status |
| :--- | :--- | :--- | :--- | :--- |
| 2026-12-05 | Paid Substack Essay | https://... | Content too short / likely paywall | Needs manual |
| 2026-12-05 | Cloudflare Blog Post | https://... | 403 Forbidden | Needs manual |
| 2026-12-05 | Flaky Site | https://... | Request timeout | Retrying (1/3) |
```

### 5.2 Retry Policy
* **Transient errors** (network timeout, HTTP `429`, HTTP `5xx`, LLM API timeout): marked `retry` and automatically retried on subsequent runs up to **3 attempts**, then moved to `failed`.
* **Permanent errors** (HTTP `401`/`403`/`404`, paywall/login wall, non-HTML): marked `failed` immediately (`retryable: false`) so they don't burn retries.

### 5.3 Per-Run Logs & Low-Noise Notification
* **Dedicated log file for every run (`~/.local/state/gistify-job/runs/YYYY-MM-DD_HH-MM-SS.log`):**
  * Each execution writes its own self-contained log (with a `latest.log` symlink pointing to the most recent run for quick `cat`/`tail` inspection).
  * **Log contents:**
    * **Header:** Run timestamp, trigger (`scheduled` vs `manual`), active time window (e.g., `2026-11-22..2026-12-06`), bookmark scope, and total duration.
    * **Summary line:** Counts for `scanned`, `saved`, `skipped`, `retrying`, `failed`, and `git push` status.
    * **Per-URL trace:** Each evaluated bookmark with status (`SAVED`, `SKIPPED`, `RETRY`, `FAILED`), fetch tier used, target `.md` path (on success), or HTTP status / error detail (on failure).
  * **Auto-pruning:** Automatically deletes run logs older than `logRetentionDays` (default: `30` days) so logs never accumulate indefinitely.
  * `launchd` `StandardErrorPath` (`~/.local/state/gistify-job/launchd.err.log`) captures any early startup/crash errors before the script opens its run log.
* **macOS notification (optional, 1 line via `osascript`):** Fires **only** when `saved > 0` or `newMisses > 0`:
  * *"Gistify Job: 3 bookmarks summarized, 1 missed (see MISSED.md)"*

### 5.4 Simple Recovery Workflow for Misses
When a paywalled or logged-in article lands in `MISSED.md`, you have three low-friction options:
1. **Manual browser fallback:** Open the link in Firefox and click the [Gistify](file:///Users/v1/My%20Projects%202025/Code/llm-firefox-plugin/README.md) extension (which reads the live authenticated DOM and commits to the same repo).
2. **CLI retry:** `gistify-job retry <url>` (useful after a transient outage or after enabling Tier 2).
3. **Dismiss:** `gistify-job dismiss <url>` to remove it from `MISSED.md` without summarizing.

---

## 6. Configuration & Secrets

Keep all config and secrets outside the summaries repo in `~/.config/gistify-job/config.json` (`chmod 600`):

```json
{
  "firefoxProfilePath": "~/Library/Application Support/Firefox/Profiles/xxxxxxxx.default-release",
  "bookmarkFolder": "Digest",
  "lookbackDays": 14,
  "ignoreDomains": ["localhost", "github.com", "youtube.com", "docs.google.com"],
  "repoPath": "~/Notes/gistify-summaries",
  "provider": "gemini",
  "apiKey": "...",
  "topics": ["ai", "engineering", "product", "finance", "science", "design", "culture", "other"],
  "fallbackReader": "none",
  "logRetentionDays": 30,
  "notifyOnActivity": true
}
```

---

## 7. Implementation Plan (2 Phases)

### Phase 1 — Minimal Working CLI (~150–200 LOC, Node.js)
1. Snapshot Firefox `places.sqlite` (+ `-wal`/`-shm`) and query bookmarks by `dateAdded` using either the default `lookbackDays` or CLI time-range flags (`--days`, `--since`/`--until`, `--today`, `--all`, `--dry-run`).
2. Implement `state.json` tracking and URL normalization (plus `--force` override).
3. Implement Tier 1 HTTP fetch + `@mozilla/readability` + quality gate.
4. Reuse [config/providers.js](file:///Users/v1/My%20Projects%202025/Code/llm-firefox-plugin/config/providers.js) and [lib/markdown.js](file:///Users/v1/My%20Projects%202025/Code/llm-firefox-plugin/lib/markdown.js) to summarize, write `.md`, and update `INDEX.md`.
5. Generate `MISSED.md`, write the per-run log (`runs/YYYY-MM-DD_HH-MM-SS.log` + `latest.log` symlink + retention pruning), and run `git pull --rebase` → `git commit` → `git push`.

### Phase 2 — Automation & Polish
1. Add `install-schedule` helper to generate and load the macOS `launchd` plist.
2. Add lockfile + offline check + `osascript` notification.
3. Add `retry` and `dismiss` subcommands.
4. Add optional Tier 2 fallback (`r.jina.ai` or Playwright) for JS-heavy sites.

---

## 8. Known Limitations & Mitigations

| Limitation | Mitigation |
| :--- | :--- |
| **Paywalled / logged-in pages fail** | Detected by quality gate, logged to `MISSED.md`, recoverable via the Firefox extension on demand. |
| **Bot-protected sites (Cloudflare, X, LinkedIn)** | Optional Tier 2 fallback; otherwise cleanly logged to `MISSED.md` without stalling the batch. |
| **Mac must be opened for Firefox Sync** | 14-day lookback + `launchd` wake catch-up ensures mobile bookmarks are processed as soon as Firefox syncs on desktop. |
| **Non-article bookmarks create noise** | Scoped to a dedicated bookmark folder (`Digest`) or filtered by domain/content-type ignore list. |
