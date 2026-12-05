# Archive: Gistify v1 (Local Downloads Approach)

This folder preserves design artifacts, security reviews, and assumptions from the **v1 prototype** of Gistify, which has been superseded by the **v2 Firefox Desktop + Android / GitHub-backed** architecture.

## What Changed from v1 to v2

| Area | v1 (Archived) | v2 (Current Plan) |
| :--- | :--- | :--- |
| **Storage Backend** | Local `Downloads/PageSummaries/` via `browser.downloads` | Private GitHub repository via GitHub Contents API |
| **Topic Classification** | Flat folder, free-form hashtags only | Controlled topic folders (`summaries/<topic>/`) + YAML frontmatter + `INDEX.md` |
| **Target Platforms** | Firefox Desktop only (temporary add-on via `about:debugging`) | Firefox Desktop + Firefox for Android via AMO + Firefox Sync |
| **Extension Manifest** | Manifest V2 (`manifest_version: 2`) | Manifest V3 (`manifest_version: 3`, `gecko` + `gecko_android`) |
| **Settings Sync** | Device-local `browser.storage.local` only | `browser.storage.sync` for preferences; `browser.storage.local` for secrets |
| **Execution Trigger** | Auto-runs immediately on popup open; bookmarks before LLM call | Explicit confirmation gate; bookmarks only after successful save |

## Contents

- [security-review-artifacts/security-first-implementation-approach.md](./security-review-artifacts/security-first-implementation-approach.md) — Original v1 security-first remediation proposal (relevant controls such as the consent gate, Markdown sanitization, and background tab lookup have been carried forward into v2).
- [security-review-artifacts/threat_model.md](./security-review-artifacts/threat_model.md) — Original v1 threat model scoped to local downloads.
- [security-review-artifacts/no-head_20260524T122726Z/report.md](./security-review-artifacts/no-head_20260524T122726Z/report.md) — Automated security review report for the v1 codebase.

See [docs/PLAN.md](../../docs/PLAN.md) and [docs/TECHNO_FUNCTIONAL.md](../../docs/TECHNO_FUNCTIONAL.md) for the active v2 design.
