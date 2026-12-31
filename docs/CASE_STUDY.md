# Inku: From prompt box to manuscript editor

Inku is a bilingual fiction editor built around a small writing problem: when a scene stalls, an earlier detail may already give the writer a way forward. The 2026 rewrite puts **Help me continue** beside the draft instead of in a separate chat. When a suggestion points back to a scene, the writer can check the passage before accepting a single word.

![Indonesian Inku editor with a chapter outline beside the draft.](../public/landing-preview.webp)

*Indonesian editor preview from the current repository. It shows the writing workspace, not an inference result.*

## What changed from 2024 to 2026

**2024 hackathon prototype:** Tim Atur Aja — Muhammad Sulthan Yasin Zain, Muhammad Boby Pratama, and Cinta Auliya Kusuma Ananda — built the original, preserved at [`v1.0.0-hackathon`](https://github.com/SulthanYasinZain/Inku/tree/v1.0.0-hackathon) (`0e93e0e`). The tagged [README](https://github.com/SulthanYasinZain/Inku/blob/v1.0.0-hackathon/README.md) records the team credits.

**2026 rewrite:** Muhammad Sulthan Yasin Zain rebuilt Inku as a solo project.

| | 2024 prototype | 2026 rewrite |
| --- | --- | --- |
| Writing surface | The React [chat page](https://github.com/SulthanYasinZain/Inku/blob/v1.0.0-hackathon/client/src/pages/Chats.jsx) posted one prompt at a time and kept the displayed exchange in component state. | A Google-authenticated [Tiptap workspace](../src/editor/WritingWorkspace.tsx) opens one chapter at a time from a private story → volume → chapter outline. |
| What the model gets | The Express [`/generate` route](https://github.com/SulthanYasinZain/Inku/blob/v1.0.0-hackathon/server/server.js) sent the prompt to Gemini 1.5 Flash with a process-wide, in-memory chat history. That history was not a saved manuscript or scoped to a writer. | The [Worker](../worker/ai/continue.ts) reads an owned, versioned chapter snapshot and sends selected excerpts, not a conversation or the entire manuscript. |
| What the writer gets back | A text response rendered as [Markdown in the conversation](https://github.com/SulthanYasinZain/Inku/blob/v1.0.0-hackathon/client/src/components/Conversation.jsx). | An [editor review](../src/editor/ContinuationReview.tsx) separates the observation, inspectable passage, and proposed prose. The writer can edit, accept, reject, or undo the insertion. |

## The ferry token

In the [product brief’s fictional example](PRD.md#4-hero-workflow-help-me-continue), Mara tucks a brass ferry token into her left boot. Later, as the last ferry boards, she has no money. A useful suggestion might point back to the sentence about the boot and propose that Mara reaches for the token. The citation establishes that she put it there; it does not prove the token is still there or that the ferry will accept it. Those are creative choices. The example is illustrative, not observed model output or a measured result.

## Engineering tradeoffs

- **Verifiable passage, fallible interpretation.** After disclosure and sync, the Worker selects text before the caret and, when available, excerpts from the previous chapter’s tail and the story opening. The serialized excerpt array is capped at 19,200 UTF-8 bytes, not a fixed token count. Gemma 4 26B A4B can name a passage alias but cannot supply the displayed quote: the server reconstructs it from the snapshot and withholds the observation and citation if the ID is unknown. The editor checks the source before showing it and rechecks before insertion. A real quote can still be irrelevant or misread; text outside the window can be missed. There is no semantic retrieval or whole-story memory. [Context selection](../worker/ai/context.ts) · [Snapshot query](../worker/ai/snapshot.ts)
- **Recover drafts rather than silently merge.** D1 accepts chapter saves only against the expected version. An already-open editor can keep writing offline into an account-scoped IndexedDB buffer; offline cold start is not supported. Divergent edits become a labeled recovery copy that can be downloaded or saved as a new chapter, without overwriting the original. Web Locks restrict same-browser chapter editing where supported; browser storage can still fail or be cleared. The editor can download the visible chapter as plain text without sync. [Versioned saves](../worker/chapters.ts) · [Sync](../src/editor/sync.ts) · [Recovery storage](../src/editor/recovery.ts) · [Export actions](../src/editor/ExportActions.tsx)
- **Cap attempts and fail closed.** Local inference is off; production inference requires the configured HTTPS origin on a non-local DNS hostname. When enabled, the approximate burst limit is three requests per account per minute, and D1 atomically reserves up to 10 attempts per account and 100 globally per UTC day. Failed or stale attempts may still consume a reservation. The Workers AI Free-plan allowance of 10,000 neurons per day can run out first; there is no paid fallback, and request caps are not a billing ceiling on a paid plan. Writing, saving, and export do not depend on AI. [Configuration](TECHNICAL_DESIGN.md#config) · [Quota reservation](../worker/ai/quota.ts) · [Inference adapter](../worker/ai/gemma.ts)

## V3: safer revisions and portable manuscripts

V3 extends the same writer-control rule from generated prose to revision and publishing: the app can help compare, restore, export, and review story facts, but none of those actions silently change canon or overwrite current work.

- **History that never rewinds.** A successful versioned chapter save archives the replaced snapshot in the same guarded D1 batch; stale, foreign, or invalid saves create no history. History is bounded to the latest 50 archived snapshots and cascades with story deletion. The History dialog compares any two saved versions with a deterministic, read-only block diff; unsaved drafts and conflict copies remain outside history. [History API](../worker/chapterVersions.ts) · [Comparison](../shared/versionComparison.ts)
- **Restore is explicit and additive.** Restoring an archived version requires a writer confirmation that spells out the replacement and blocked states. The request carries the expected current version, so stale restores conflict rather than overwrite; a successful restore archives the replaced current snapshot, writes the selected content as `version + 1`, and never merges other records or calls AI. Corrupted or unsupported archived snapshots fail without touching the current chapter. [Version history UI](../src/editor/VersionHistory.tsx)
- **Portable exports without a server dependency.** Whole-story export now offers TXT, EPUB 3, and DOCX from the same fresh-manifest cursor walk. The client validates every page before building a file, so aborts or malformed later pages never yield a partial download. A dependency-free stored ZIP writer with CRC-32 builds deterministic packages; EPUB includes a stored first `mimetype`, OPF spine, navigation, and XHTML pages, while DOCX preserves headings, emphasis, hard breaks, and metadata. Exports contain only account-saved manuscript content and exclude deck data, drafts, and conflict copies. [Export formats](../src/editor/exportFormats.ts) · [ZIP writer](../src/editor/zip.ts)
- **Local foundations, honestly labeled.** Timeline and relationship work in M33–M39 is a set of side-effect-free shared models plus a bilingual graph component: ordering, evidence contracts, stale-source visibility, graph neighbors/components, and review-only consistency findings. Tests cover those primitives, but they are not yet wired to D1 routes or mounted in the production workspace. They demonstrate the review architecture without claiming a live timeline or relationship feature.
- **What V3 did not change.** AI remains optional; no live model run was used for the V3 evaluation. Embeddings/Vectorize remain on the documented M31 hold, PDF export remains deferred, and writing, saving, version history, and export do not depend on inference.

The [V3 evaluation](EVALUATION.md#v3-evaluation-revision-safety-and-publishing) records the local gate: 14 files / 94 tests passed, with timeline and relationship scope kept explicit. These are guardrail and behavior checks, not a usability study or a quality claim about model-generated story events.

## Reproduce the core behavior without inference

From the repository root with Node 26, run:

```sh
npm ci
npm run eval:local
npm run eval:v3
npm test -- tests/worker.test.ts tests/continuation.test.ts tests/continuation-text.test.ts
```

The [V3 evaluation](EVALUATION.md#v3-evaluation-revision-safety-and-publishing) checks the revision and export gate locally with temporary D1 and no live inference. The [eight seeded continuation cases](EVALUATION.md) check which text reaches the model boundary, including what stays out after the caret. The [Worker fixture](../tests/worker.test.ts) seeds a brass-token passage in an earlier chapter, requests help at the empty next chapter’s caret, and checks that the returned quote exactly matches the saved passage. Fake bindings also exercise quota exhaustion without contacting Workers AI. The [review](../tests/continuation.test.ts) and [insertion](../tests/continuation-text.test.ts) tests check stale-source rejection and one-step undo. These checks use temporary local D1 and require neither Google credentials nor a real inference call.

## What the real model runs found

On December 22, 2026, all eight synthetic REST responses in the baseline parsed through Inku’s Gemma adapter, but every alias and observation was null: **0/5 expected citations and 0/3 grounded, useful Indonesian continuations**. Both ferry variants used the token without naming its source. The local fixtures show that Inku displays the exact saved quote when given a valid alias; in this run there was no alias to resolve.

Round A changed only the prompt to select a passage before drafting. **8/8 parsed, 5/5 matched the expected evidence, and 3/3 controls were acceptable on AI-assisted review.** Strict Indonesian usefulness improved to **2/3**: the token and cup were relevant, but the promise case used an English observation with unsupported gender and invented a time in the prose despite using the intended rhythm. Both English callbacks used the intended clues.

[Round B](EVALUATION.md#round-b--localize-the-instruction-and-act-on-established-details) added an instruction to stay in the requested language, preserve prior facts, and act on established details. Again **8/8 parsed, 5/5 cited the exact evidence, and 3/3 controls were acceptable**, with no literal leakage detected. All three Indonesian callbacks were usable with light edits on AI-assisted review, not human ratings; both English callbacks used their clues. The ferry motive and the cup’s placement timing still involved inference rather than facts established by the quote.

Round B took a median **2.51 s** from REST POST through local checks and used **59.90 estimated neurons**; actual metered usage is unknown. One response per synthetic fixture in each round does not establish repeatability, writer-facing latency, or adoption.

The baseline recommendation was **no rollout**. The owner separately enabled production inference via a Wrangler override on December 22, 2026. The [release configuration](TECHNICAL_DESIGN.md#config) keeps production opted in when Workers Builds deploys from `main`, while local inference stays off. The override was not evidence of quality, and the synthetic results do not confirm this revision’s deployment or a signed-in production walkthrough.
