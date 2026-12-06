# Gistify Point of View Product Vision and Technical Design

> **AI disclosure** — AI generates the points of view on this page using several sources from the internet.

Gistify turns a personal bookmark archive into a place to develop opinions. Open one private URL on desktop or mobile to see two sections. **Living Point of View** develops a considered position using evidence from within one topic. **Spiky POV** draws on the whole archive to make an original, defensible argument that depends on ideas from different topics. The articles show up as evidence behind each position. The main thing to read is the argument.

Today, the Firefox extension and bookmark job already write structured Markdown to the same knowledge base. Each note carries a source URL, a capture date, a topic, tags, and summary sections. The proposed synthesis job and website build on those notes. [Current Gistify specification](TECHNO_FUNCTIONAL.md)

## Living Point of View

**What position makes sense given the evidence I’ve collected on this topic, and where does it stop applying?**

Choose a topic such as AI, then open a durable question such as “When should AI agents act autonomously?” The page leads with the current position and its practical implication. It shows the strongest support, a counterargument or limiting case when evidence exists, the conditions that change the answer, and an open question that could move the position. Each source link shows why the source matters to the argument.

An illustrative position might be **“Give agents more autonomy when errors are visible and reversible.”** Earlier AI notes on automation bias might explain why routine human review can miss plausible mistakes. Later AI notes on observable workflows might provide the conditions under which autonomy is easier to supervise. A saved account of failures with delayed consequences could narrow the position to tasks with fast feedback. Together, those claims give the reader a bounded position and a way to apply it.

Each question has a stable URL and a revision history. The synthesis job searches the full history of the selected topic, including older material that challenges a new claim. When evidence changes the conclusion, an important qualification, or the confidence in either, the page records what changed and which evidence prompted it. When the evidence is thin, the page can show a tentative position or an open question. A new note that repeats a familiar claim can update the evidence without creating a new revision.

## Spiky POV

**What could I believe, try, or predict by connecting ideas I encountered in different fields?**

Each POV opens with a clear claim and a short argument. It identifies the reasoning contributed by each topic, explains why the ideas connect, and states a practical implication. It also shows where the analogy could break or gives an observation that would weaken the claim. A take can use any topic in the archive. To qualify, it should need evidence from at least two distinct topics.

An illustrative take might be **“Teach AI oversight by letting users catch one convincing mistake.”** An older aviation training note could contribute the idea of rehearsing rare failures. A newer AI note could contribute evidence that people accept plausible suggestions too readily. A product note on onboarding friction could narrow the application to high-stakes workflows. The resulting hypothesis is testable. Compare whether people catch a later AI error after completing a short practice exercise versus a standard walkthrough.

The job looks across capture dates for shared mechanisms, conflicting assumptions, and ideas that transfer from one domain to another. It adds a take only when the connection produces a distinct implication and the linked evidence supports each step of the reasoning. Related evidence can strengthen, qualify, or overturn a published take at its existing URL. Quiet periods are expected when nothing clears that threshold.

## Shared Technical Design

### Website and access

The signed-in home page has two sections. Living Point of View lists topics and their active questions, with an indicator for substantive changes. Spiky POV shows a small set of current takes, with links to their full arguments. Both experiences put the position and implication first, with evidence and revisions available on demand.

Show the AI disclosure above the generated content on the home page, topic pages, and individual POV pages.

| URL | Content |
| --- | --- |
| `/` | Living Point of View and Spiky POV |
| `/topics/<topic>` | Questions and current positions grounded in that topic |
| `/topics/<topic>/<question>` | One living position with cited evidence and revisions |
| `/spiky/<take>` | One cross-topic argument with cited evidence and revisions |

Host the read-only site behind authentication. Apply the same access checks to page data, revision history, build previews, and any delivered assets containing private material. Keep repository and model credentials on the worker or hosting server. Send only the evidence excerpts needed for a synthesis request to the configured model provider.

### Evidence and synthesis

1. **Ingest saved notes.** Read the configured summaries directory from a specific revision of the private knowledge repo. Parse frontmatter and index individual claims from the summary, key insights, notable opinions, and highlights. Store the source URL, topic, capture date, note path, saved excerpt, and stable claim ID. Use the existing capture date as a timeline marker and display it as such. Track revisions by content hash so corrected notes can invalidate old evidence. Group duplicates and sources that report the same underlying evidence.
2. **Retrieve relevant claims.** For a living position, restrict retrieval to the selected topic and search for both supporting and challenging evidence across its history. For a spiky take, search the entire archive for related mechanisms across different topics and dates. Start with a lexical index and add semantic retrieval if evaluation shows it finds meaningful connections the first pass misses.
3. **Generate and verify structured arguments.** Ask the model to return a position, rationale, implication, limitations, and evidence IDs. Treat saved excerpts as source material. Reject unknown or out-of-scope IDs and check that each material assertion follows from its cited excerpts or is identified as inference. Show saved summaries as paraphrases unless a quotation can be verified against the original.
4. **Publish revisions.** Give each question and take a stable ID. Store versioned records containing the argument, cited claims, source revision, update timestamp, and change rationale. Compare proposed content with the published version to catch restatements and near-duplicate takes. Publish the verified records and site together so pages and citations refer to the same snapshot.

### Automatic updates

Run the worker after a push that changes saved notes, with a scheduled reconciliation run to catch missed events. Backfill the existing archive on the first run. On later runs, use changed claims to find affected positions, reconsider relevant existing takes, and look for new cross-topic connections. A note moved between topics affects both topic indexes. If evidence is removed or corrected, recheck affected arguments and withdraw any current claim that loses essential support. Retired URLs can show the withdrawal reason. Omit deleted private excerpts from accessible history.

Process one source revision at a time and make retries safe to repeat. Switch the authenticated site to the new snapshot only after verification and build succeed. A failed run leaves the last successful snapshot available, with the last refresh time visible separately from the date a position changed.

### First Release and Acceptance Criteria

Start with one private knowledge repo, the full historical archive, and a few durable questions for the topics with enough material to support them. Maintain those questions in configuration so they stay stable while the evidence evolves. Auto-publish passing arguments to the private site. Use a fixed sample of saved notes to review whether the output is useful before tuning retrieval or adding more topics.

- A living position on AI uses AI evidence only. Adding a materially different older or newer AI source can change its conclusion or limits, and the revision explains why.
- A spiky take uses evidence from distinct topics. Removing one of its contributing ideas breaks or materially changes the argument. The result suggests a decision, prediction, or test.
- A duplicate source does not inflate the evidence. A citation opens the relevant saved note and gives the reader a path to the original.
- Both sections are available from one signed-in URL on desktop and mobile. New notes appear in the synthesis automatically when they change an argument. Replaying a run produces no duplicate revisions or take pages.
- During evaluation, a reader can point to an argument they had not considered before and explain what it changes. For a living position, they can also explain a credible objection or where the position stops applying.
