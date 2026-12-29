# M24 — Semantic retrieval feasibility

**Status:** local evaluation complete; no retrieval code, embeddings, Vectorize index, production migration, or live inference.

## Question

Can Inku improve long-story recall beyond the bounded M10 context and writer-approved M15–M23 knowledge without exceeding the Workers Free operating budget or weakening writer control?

## Local benchmark

The benchmark uses the eight existing synthetic bilingual continuation fixtures in [evaluation/stories.ts](../evaluation/stories.ts): five cases with a known earlier clue and three controls with no useful earlier clue. It ranks opening/previous-chapter blocks with a transparent token-overlap baseline, using the active passage as the query. It reports recall@3 for positive cases separately from false-positive retrieval on controls. The measured baseline recovered 3/5 positive clues (recall@3 = 0.60) and returned non-empty hits for 2/3 controls (false-positive rate = 0.67). The Indonesian promise and object clues were missed, while the unrelated controls overlapped on the shared name Rini.

Run:

    npm run eval:retrieval

This is a feasibility signal, not a model-quality claim. It does not call Workers AI, create embeddings, contact Vectorize, or use real stories.

## Decision gate

Do not add Vectorize or background indexing yet. First measure a real embedding model and Vectorize cost/latency in an explicitly authorized synthetic-only experiment. M24 keeps the retrieval seam conceptual: source IDs remain stable, saved summaries are versioned, and M19 passage links preserve exact evidence without being silently retargeted.

Proceed to M25 only if an authorized benchmark shows positive recall@3 improves over the bounded baseline without increasing control false positives; Indonesian and English results are both acceptable; indexing/query costs fit Workers Free; stale versions refresh safely; and retrieval returns stable source IDs that the context engine can re-read and cite.

## Current architecture implication

M24 adds no D1 tables or production bindings. M25 should evaluate retrieval over writer-approved chapter/volume summaries first, with raw manuscript passages remaining server-retrieved evidence. Deck notes, saved quotes, and unapproved AI drafts remain excluded unless a later milestone explicitly changes that decision.
