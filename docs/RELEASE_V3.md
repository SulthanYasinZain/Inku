# Inku V3 release notes

## Status

The V3 milestone series is complete through M44 on the pushed `main` branch. V3 adds writer-controlled chapter history, readable comparison and explicit restore, plus client-side EPUB 3 and DOCX exports alongside TXT. Timeline and relationship work is included as deterministic local foundations, not yet as persisted workspace features.

## Included

- Chapter version history with a bounded archive of the latest 50 replaced snapshots, owner-scoped APIs, optimistic concurrency, and cascade deletion (`migrations/0008_chapter_versions.sql`).
- Read-only, block-level comparison of any two saved chapter versions with bilingual Indonesian/English labels.
- Explicit writer-confirmed restore that adds a new current version, archives the replaced snapshot, rejects stale or corrupted targets, and never rewinds version numbers or merges other data.
- Whole-story TXT, EPUB 3, and DOCX exports built client-side from the existing fresh-manifest, validated cursor pipeline, with deterministic ZIP packaging and no partial downloads.
- Timeline and relationship foundations: deterministic ordering, evidence contracts, workspace/filter models, review-only continuity and consistency checks, and a bilingual relationship graph component. These M33–M39 modules are local-only and are not yet wired to production routes or mounted in the workspace.
- Bilingual Indonesian/English controls and copy, updated privacy disclosures for version history and EPUB/DOCX export, and a V3 evaluation gate that keeps local-only scope visible.

## Quality gates

- Full local verification: 45 test files, 506 tests passed with bounded workers.
- V3 evaluation: `npm run eval:v3` passes 14 files / 94 tests. The `evaluateV3` gate passes only when timeline safety, relationship safety, version history safety, explicit restore safety, export integrity, bilingual behavior, and writer-control safety all pass.
- Scope recorded by the gate: timeline `local-foundations-only`, relationship graph `local-component-only`, version history `editor-and-api`, exports `editor-client`, live inference `not-evaluated`.
- No live model inference was used for V3. The M31 hold on embeddings/Vectorize and the M14 synthetic continuation findings remain unchanged; production AI configuration was not altered by M44.
- Deployment: `0008_chapter_versions.sql` was applied before the M40 push. M41–M44 added no migrations; each milestone was pushed to `main` and production-verified through public health/privacy checks and deployed assets.

## Scope boundary

V3 does not silently establish canon, modify manuscript text, use background inference, or add embeddings/Vectorize. Version restore requires explicit confirmation and only archived saved snapshots can be restored; unsaved drafts and conflict copies stay outside history. Exports contain only account-saved manuscript content and exclude deck data, drafts, and conflict copies. PDF export remains deferred. Timeline event persistence and a mounted relationship-graph workspace remain future work.
