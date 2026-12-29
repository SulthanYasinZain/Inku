# Inku V2 release notes

## Status

The V2 milestone series is complete through M32 on the pushed `main` branch. V2 extends the writer-first editor with a manually governed story knowledge layer while keeping AI optional and reviewable.

## Included

- Story deck entries for characters, items, and locations with labeled relationships.
- Passage links that store server-derived quotes and flag changed source chapters.
- Evidence-backed entity extraction with explicit writer approval and duplicate protection.
- Versioned chapter and volume summaries with stale-source checks and draft review.
- Bounded retrieval seams, deterministic story search, conservative continuity checks, and plot-thread review.
- Bilingual Indonesian/English controls and privacy disclosures.

## Quality gates

- Full local verification: 32 test files, 432 tests passed.
- Offline continuation evaluation: 14 tests passed.
- Retrieval feasibility: lexical recall@3 0.60 and control false-positive rate 0.67. The M31 gate therefore remains a documented hold on embeddings/Vectorize rather than making an unsupported quality claim.
- Production configuration remains AI-enabled, but no additional live inference was used for the V2 evaluation.

## Scope boundary

V2 does not silently establish canon, modify manuscript text, use background inference, or add embeddings/Vectorize. Knowledge suggestions, summaries, continuity findings, and search results remain reviewable.
