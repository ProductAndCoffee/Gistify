# Gistify ✨

**Gistify** is a fast, AI-powered Firefox WebExtension (Manifest V3) for **Firefox Desktop** and **Firefox for Android**. With one deliberate click, it extracts the article, generates a structured summary and topic classification using your own LLM API key, commits a sanitized Markdown file with YAML frontmatter to your **private GitHub repository**, updates a central `INDEX.md` for on-demand LLM ingestion, and bookmarks the page in Firefox.

<div align="center">
  <img src="icons/icon-96.png" alt="Gistify Logo" width="96" height="96">
</div>

## Features

- 🧠 **Structured AI Summaries & Topic Classification:** Classifies articles into your custom topic folders (`summaries/<topic>/YYYY-MM-DD-slug.md`) with YAML frontmatter, key insights, notable opinions, highlights, and tags.
- 🗂️ **GitHub-Backed Knowledge Base + `INDEX.md`:** Commits plain Markdown straight to a private GitHub repository and maintains a compact `INDEX.md` table so any LLM can triage and ingest your saved notes on demand.
- 📱 **Firefox Desktop + Firefox for Android:** Built on Manifest V3 (`gecko` + `gecko_android` 131+) with a responsive UI and `gistify.config.json` repo-backed preference sync across devices.
- 🛡️ **Security-First Workflow:** Explicit confirmation gate before sending any page content, URL & private-window guards, opt-in full-page fallback, sanitized Markdown output, and device-local secret storage.
- 🔖 **Auto-Bookmarking (Desktop):** Bookmarks summarized pages into a Firefox-synced folder after save succeeds (gracefully skipped on Firefox for Android where the `bookmarks` extension API is unsupported).

## Installation (Developer Mode)

1. Clone or download this repository.
2. Open Firefox and navigate to `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on...** and select [manifest.json](manifest.json).
4. Open Gistify's **Settings** page to enter your LLM API key and a fine-grained GitHub Personal Access Token scoped to your private summaries repository (`Contents: Read and write`).

## macOS Dashboard

The standalone Gistify app manages bookmark runs, scheduling, logs, and credentials. See the [macOS app setup and build instructions](mac-app/README.md).

## Running Tests

```bash
node --test tests/*.test.js
```

## Documentation

- [Implementation Plan](docs/PLAN.md)
- [Techno-Functional Documentation](docs/TECHNO_FUNCTIONAL.md)
- [Archived v1 Local-Downloads Docs](archive/v1-local-downloads/README.md)

## License

MIT License. See [LICENSE](LICENSE) for details.
