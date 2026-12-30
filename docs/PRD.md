# Inku — Product Requirements Document

**Version:** 1.2 · 2026 rewrite  
**Status:** Product direction defined  
**Delivery:** Spare-time project, under five hours per week, no fixed deadline.

## 1. Problem statement

Writers often know what they want to say but struggle to turn ideas into prose. As a story grows, they lose track of details introduced earlier: a forgotten object, an unresolved promise, or a character who knows something they shouldn't.

Traditional word processors leave that work to the writer. General-purpose AI chatbots require writers to repeatedly explain their story and move between writing and conversation.

Inku brings context-aware assistance directly into the writing surface, helping writers develop the story they have already started without taking ownership of it.

## 2. Target user & non-users

**Primary user:** An aspiring or hobbyist fiction writer working on Indonesian or English fiction, from short stories up to multi-volume novels, who has ideas but needs help expressing them, getting unstuck, or maintaining continuity.

Inku supports Indonesian and English. Indonesian is the primary evaluation language.

**Not designed for:**

- Academic, business, or general-purpose document creation.
- Professional publishing, typesetting, or editorial collaboration.
- Users who want AI to autonomously produce a finished novel.

## 3. Core insight & differentiator

**Inku should remember what the writer has written.**

A useful writing companion doesn't just generate plausible prose. It notices opportunities specific to the current story and points to the passage that informed its suggestion.

The broader vision includes forgotten plot threads, continuity checks, cliché detection, callbacks, and story decks (characters, items, locations). V1 proves this concept through one bounded workflow: **finding something from earlier in the story that could help the writer continue.**

Established story facts must be distinguishable from proposed creative directions. Supporting passages must come from the actual draft, not model-generated quotations. V1 is explicit that Inku only sees the context it was sent — never claim memory of text it did not receive.

## 4. Hero workflow: Help me continue

A writer is drafting a story about Mara escaping a flooded city.

1. **Write naturally.** Early in the story, the writer establishes:

   > Mara tucked the brass ferry token into her left boot.

2. **Get stuck.** Several paragraphs later, the writer reaches:

   > The last ferry was boarding. Mara had no money.

3. **Request assistance.** At the cursor, the writer chooses **Help me continue**. Pending changes must finish syncing first.

4. **Discover a connection.** Inku presents a compact suggestion beside the draft:

   > **Remember the ferry token?**  
   > Mara may already have a way aboard. Earlier, she hid a token in her boot.
   >
   > *“Mara tucked the brass ferry token into her left boot.”* — **View passage**

5. **Review proposed prose.**

   > She reached into her boot. The brass token was still there, cold against her fingertips.

   **Accept** · **Edit suggestion** · **Reject**

6. **Stay in control.** Accepting inserts the proposal at the intended position. Editing changes the proposal before insertion. Rejecting leaves the draft untouched. Accepted insertions are undoable.

The workflow succeeds when the writer discovers a useful connection they had overlooked — not merely when the model generates fluent text.

## 5. V1 scope

### Must have

- [ ] Google sign-in required to reach the editor; no anonymous writing.
- [ ] Distraction-free editor with basic prose formatting.
- [ ] Story → Volume → Chapter structure. Chapters are the save, load and AI unit; volumes group chapters.
- [ ] Private story library: at most 5 stories per account; create, open, rename, delete, export, add volumes and chapters.
- [ ] Reliable cloud saving with optimistic concurrency and visible states.
- [ ] User-scoped local recovery buffer (IndexedDB) for in-progress edits and sync failures.
- [ ] Context-aware **Help me continue** grounded in the acknowledged chapter snapshot, with verifiable supporting passages.
- [ ] Accept, edit, reject, and undo for generated continuations.
- [ ] Indonesian and English interfaces, generation, and privacy policies.
- [ ] Public deployment with layered AI usage limits and graceful failure states.

### Should have

- [ ] Keyboard shortcut for the hero workflow.
- [ ] Optional sample story demonstrating a meaningful callback.
- [ ] Word count and subtle highlighting of referenced passages.
- [ ] Regeneration for alternative continuations.
- [ ] Same-device edit locking so only one tab edits a chapter at a time.

### Won't have in V1

- Anonymous writing, guest drafts, or import-on-sign-in.
- Story decks (characters, items, locations), automatic entity extraction, or mention linking.
- Chapter/volume summaries, embeddings, Vectorize, or semantic retrieval.
- Continuity audits, cliché detection, or unresolved plot-thread tracking.
- Version history, comments, real-time collaboration, or sharing.
- Folders, tags, search, or team workspaces.
- Page layouts, tables, complex imports, or template marketplace.
- Mobile-specific editing experiences.
- Authentication providers other than Google.

### V2+ candidates (schema must not block them)

- Story decks: `deck_entries` (story-level, kind = character/item/location, summary/details) and `deck_mentions` (pointer to volume + chapter + text range + quoted text).
- Parallel-safe decoupling: chapters are referenced by stable id so reordering volumes/chapters never breaks mentions.
- Automatic extraction on idle chapter save using a cheap model (e.g. Granite Micro), human-approved.
- Chapter/volume summaries, then Vectorize semantic retrieval.
- Continuity audits, cliché detection, version history, collaboration.

## 6. Product behavior & limits

### Identity and access

- Google sign-in is required to open the editor. The login page explains cloud saving and privacy briefly.
- Unauthenticated deep links redirect to login and return to a validated same-origin path; story ownership is still verified server-side.
- If the session expires mid-edit, pending edits stay in the user-scoped IndexedDB buffer, sync and AI pause, and the same account must re-authenticate to resume. Never upload under a different account.
- Offline: editing the already-open chapter continues into the local buffer and reconciles on reconnect. **Offline cold start is not supported in V1.**
- Sign-out flushes pending changes first; if that fails, offer retry, export, or explicit discard. Clear account-scoped cached data across tabs.

### Stories, volumes and chapters

- Flat library, max **5 stories per account**, enforced server-side via a `slot` (1–5) with a unique constraint on (user_id, slot). Show "3 of 5 stories".
- At capacity, explain that an existing story must be exported and deleted before creating another.
- A story contains ordered **volumes**; a volume contains ordered **chapters**. New stories start with one volume ("Volume 1") and one chapter.
- **No fixed page count.** Writers add chapters and volumes indefinitely; chapters are lazy-loaded, so opening a large novel is approximately independent of total length.
- Section ceiling: warn around 400 KB serialized Tiptap JSON per chapter; at ~500 KB offer "Continue in a new chapter". Never truncate. Oversized pasted content stays locally buffered until split or exported.
- Chapter ordering is append-only in V1 (no drag-and-drop reordering); renaming is allowed.
- Export assembles chapters in volume/chapter order; paginate large exports.
- No stories/volumes/chapters content is stored in application logs.

### Saving and synchronization

- Instant local autosave to the IndexedDB buffer (~300 ms after edits).
- Cloud save to D1 after ~3 seconds idle, minimum 15-second interval between routine saves per chapter; explicit flush on navigation, blur and AI request.
- Serialize requests per chapter; capture local edit sequence when sending and only clear dirty state if nothing newer exists on response.
- Use optimistic concurrency: conditional `UPDATE ... WHERE id = ? AND owner = ? AND version = ?`, incrementing `version`. Server timestamps are display-only, not conflict resolution.
- Save is hard-limited by D1's 2,000,000-byte row/value ceiling; the 500 KB chapter warn/hard thresholds keep chapters far below it. Use bound parameters, never SQL interpolation.
- Visible states: **Saving**, **Saved to account**, **Saved on device**, **Sync failed**, **Conflict copy**.
- Two tabs: Web Locks allow one editing tab per chapter; other tabs are read-only with takeover after release.
- Same-chapter conflict across devices: first accepted save wins; the other version is preserved as a labeled recovery copy the writer can export or save as a new chapter — never silently overwritten, never a sixth story.

### AI access and grounding

- AI requires a signed-in session and fully synchronized chapter snapshot; the AI request flushes pending edits first.
- Generation is anchored to an immutable acknowledged snapshot identified by `storyId`, `volumeId`, `chapterId`, `chapterVersion`, cursor anchor and language.
- The Worker re-derives ordered passage IDs and exact text ranges from that snapshot and supplies bounded context: roughly 2,000–3,000 tokens before the cursor in the active chapter, plus bounded excerpts from the immediately previous chapter and the story's opening chapter when useful. Total input budget documented and small (~6,000–8,000 tokens initially).
- The model may return an observation, proposed prose, and a supporting passage ID — **never a quotation string**. The Worker validates the ID against the supplied context and constructs the quotation from real text.
- If no trustworthy earlier passage exists, say so and offer a continuation without an invented story detail.
- A result becomes stale if the chapter version or local edit sequence changes during generation; stale proposals cannot be inserted and can be regenerated.
- If the story exceeds the context budget, Inku says plainly that only part of the story was considered.
- AI must never be needed to write, save, or export.

### AI usage and cost controls

All quotas checked before inference; fail closed.

| Layer | Limit |
|---|---|
| Cloudflare Rate Limiting binding | 3 requests per account per minute |
| D1 account quota | 10 requests per account per UTC day |
| D1 global quota | 100 requests across all accounts per UTC day |
| Workers AI free-tier backstop | 10,000 neurons/day; exhaustion returns HTTP 429 error 3036 and never falls back to paid inference |

Personal and global exhaustion return distinct 429 states. Quota reservation is atomic in D1 before invoking Workers AI. Rejected requests make no AI call.

### Privacy

- Server stores account identity/session data, story structure, chapter titles, current chapter content snapshots, version counters and usage counters. No prompt history, rejected suggestions, embeddings or manuscript analytics.
- Disclose cloud storage and third-party AI processing (Cloudflare Workers AI) in Indonesian and English privacy policies.
- Hard-delete cloud stories on request (cascade chapters/volumes). Disclose that D1 recovery mechanisms may retain recoverable data up to seven days on Free, and that disconnected devices cannot be erased remotely.
- Never claim end-to-end encryption. Minimize OAuth token storage.
- `.txt`, EPUB, and DOCX manuscript export available from the editor regardless of AI availability.

## 7. Key UX principles

- **Document first.** The writing surface owns the screen. AI appears only when invited.
- **Minimal by default.** iA Writer's visual restraint with Cursor-style contextual assistance.
- **Evidence over confidence.** The writer can inspect the passage behind a suggestion.
- **Propose, never impose.** AI cannot modify authored text without approval.
- **Protect writing flow.** Connectivity and AI availability must never gate basic writing.
- **Make persistence visible.** Writers know whether work is on the server, in the local buffer, or both.
- **Be honest about memory.** Never imply recall beyond the supplied context.

## 8. Technical constraints

| Area | Decision |
|---|---|
| Frontend | React, Vite, TypeScript, Tailwind CSS |
| Editor | Tiptap |
| Local buffer | IndexedDB via `idb-keyval`, keyed by user/story/chapter |
| API and hosting | Cloudflare Workers + Workers Static Assets |
| Authentication | Better Auth (MIT), Google OAuth only, D1 sessions |
| Persistence | Cloudflare D1 (same database as auth) |
| Inference | Workers AI binding, `@cf/google/gemma-4-26b-a4b-it` |
| Retrieval | None in V1; bounded context only |

Owned domain is available and will be used for production OAuth verification.

### Initial data model (D1)

- `stories`: id, user_id, slot (1–5, unique per user), title, created_at, updated_at.
- `volumes`: id, story_id, position, title, created_at, updated_at. Unique (story_id, position).
- `chapters`: id, volume_id, position, title, content_json, schema_version, version, created_at, updated_at. Unique (volume_id, position).
- `ai_usage_daily`: day_utc, subject_key, request_count — plus a reserved global counter key.
- Better Auth tables (user, account, session, verification) generated by its CLI; FKs cascade from stories to volumes and chapters.

V2 decks will be `deck_entries` (story-level) + `deck_mentions` (entry_id → volume_id, chapter_id, offsets, quoted_text), referencing stable ids so reordering never breaks links.

## 9. Failure and edge cases

| Situation | Expected behavior |
|---|---|
| Not signed in | Login page; preserve validated same-origin return path. |
| Session expires mid-edit | Keep edits in local buffer; pause sync and AI; same account re-authenticates; never cross-account upload. |
| Offline while editing | Continue in buffer, show "Saved on device · waiting to sync", reconcile on reconnect; no offline cold start. |
| Sync/network failure | Retry with bounded backoff; show Sync failed; status visible on navigation. |
| Two tabs, same chapter | One editor tab via Web Locks; other read-only with takeover. |
| Same-chapter conflict | Preserve labeled recovery copy; offer export or new chapter; never overwrite. |
| Story deleted elsewhere | Remove clean cache; keep dirty buffer as recovery; never resurrect. |
| Chapter reaches size threshold | Warn at 400 KB; offer "Continue in a new chapter" near 500 KB; never truncate; local buffer retains. |
| 5-story limit | Server refuses 6th; explain; deleting remains possible. |
| Requested AI while unsynced/offline | Explain sync needed; writing and export unaffected. |
| Draft edits during generation | Mark stale; cannot insert; offer regenerate. |
| No meaningful connection found | Say so; offer continuation without invented earlier detail. |
| Invalid passage ID | Withhold observation and citation. |
| Draft exceeds context budget | Say only part of the story was considered. |
| Personal quota exhausted | Explain reset; writing continues. |
| Global or free-tier exhaustion | Say AI is temporarily unavailable for everyone; never trigger paid fallback. |
| Browser storage fails | Warn, preserve, export, evict clean caches. |
| Invalid/malformed AI payload | Reject and show generic failure; do not crash; log without content. |

## 10. Success criteria & demonstration

| Criterion | Evidence |
|---|---|
| Access | Public app; Google sign-in opens a private library; unauthenticated editor URLs redirect. |
| Structure | Writer creates a story with multiple volumes/chapters; there is no fixed page count. |
| Reliable persistence | Refresh, reconnect, concurrent saves and session expiry preserve work without silent overwrite or cross-account exposure. |
| Useful assistance | Dogfooding produces at least three genuinely useful story-specific suggestions across drafts, evaluated primarily in Indonesian. |
| Grounded suggestions | Every citation resolves to an actual passage in the acknowledged snapshot; invalid references withheld. |
| Writer control | No generated text enters the document without approval; stale proposals rejected. |
| Bounded operation | Quota exhaustion blocks further inference without interrupting writing, saving or export. |
| Portfolio quality | Published case study compares the 2024 prototype with the 2026 rewrite and explains decisions. |

**Demo (under two minutes):** sign in, create a story, write the ferry-token callback into a chapter, click **Help me continue**, inspect the cited passage, edit and accept the continuation, add a new chapter to a second volume, refresh and show persistence; show rejection leaves text unchanged; show one quota-exhaustion state.

Success is measured through dogfooding and repeatable seeded test stories, not adoption, revenue, or user interviews.

## 11. Risks

- **Generic output:** model produces fluent but interchangeable prose. Evaluate against seeded Indonesian stories with specific earlier details.
- **False confidence:** real quotation can support a wrong interpretation. Frame connections as possibilities.
- **Limited memory:** bounded context means V1 may miss a detail from early in a long novel. Say so; retrieval/decks are the V2 answer.
- **Synchronization bugs:** local buffer + cloud save + concurrency has more failure modes than either alone. Prefer recovery over seamless appearance; test hard.
- **Free-tier capacity:** neuron exhaustion may arrive before request quotas. Measure real token costs.
- **Scope creep:** every feature must strengthen the hero workflow or protect the writer's work.
- **Limited validation:** dogfooding does not prove demand.

## 12. Open questions

- Exact input/output token budgets for acceptable callback quality, latency and neuron consumption on Gemma 4 26B A4B.
- How reliably the model finds useful callbacks in Indonesian vs English.
- Safe chapter size thresholds after measuring real Indonesian prose serialization density.
- Whether volume summaries are needed before V2 decks, or can wait.

## 13. What makes this portfolio-worthy

The 2024 hackathon prototype was an AI chatbot for fiction writers. The 2026 rewrite demonstrates turning that idea into a focused, dependable product.

The case study shows:

- Product reasoning replacing chat with contextual, document-first assistance that is honest about what it can recall.
- Full-stack engineering: rich-text editing, Google auth, hierarchical document storage, optimistic concurrency, offline recovery buffer, serverless inference, quota enforcement, deployment.
- Deliberate handling of AI grounding, privacy, cost and failure recovery.
- Side-by-side comparison of the 2024 and 2026 experiences, including tradeoffs and lessons.

**Finish line: one polished, useful writing experience — not a comprehensive suite of AI features.**
