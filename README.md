# Inku

An Indonesian- and English-language fiction editor with optional AI assistance grounded in selected passages from your saved draft.

[Case study](docs/CASE_STUDY.md) · [Evaluation](docs/EVALUATION.md) · [V3 release notes](docs/RELEASE_V3.md) · [V2 release notes](docs/RELEASE_V2.md) · [Product requirements](docs/PRD.md) · [Technical design](docs/TECHNICAL_DESIGN.md)

## Quickstart

```sh
npm install
npm run db:migrate:local
npm run dev
```

Use Node 26 and open <http://localhost:5173>. Before starting the dev server, copy
`.dev.vars.example` to `.dev.vars` and set `BETTER_AUTH_SECRET` to a fresh random
value (generate one with `npx auth secret`). Never commit `.dev.vars`. Keep the
local `BETTER_AUTH_URL` at `http://localhost:5173` and `AI_ENABLED=false`. Vite
does not connect to remote bindings, and the Worker blocks inference on localhost
even if the flag is `true`: the request must match the configured non-loopback
HTTPS origin exactly. Set `BETTER_AUTH_API_KEY` to
enable the Better Auth dashboard, or leave it blank to run without the dashboard.
Leave the Google credentials blank to run locally with sign-in disabled.

To enable Google sign-in, use a Google OAuth web client with these authorized
redirect URIs and set both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`:

- `http://localhost:5173/api/auth/callback/google`
- `https://inku.mavetro.tech/api/auth/callback/google`

Register the callback URIs exactly as shown in the Google Cloud console. If
Google restricts access to test users, add the accounts that need to sign in
in Google Auth Platform.

Run `npm run verify` to test and build. After building, preview the production
configuration with `npx wrangler deploy --dry-run`.

For a production release, use `npx wrangler secret put <NAME>` to set a fresh
`BETTER_AUTH_SECRET` (different from local dev), `BETTER_AUTH_API_KEY` for the
dashboard, and both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` for Google sign-in.
Apply schema changes explicitly with `npm run db:migrate:remote`, then use
`npm run deploy`. `wrangler.jsonc` sets the production `BETTER_AUTH_URL`, which
the Worker uses for Google callbacks and secure cookies; `.dev.vars` overrides
it for local development only.

Production opts in to inference with `AI_ENABLED` set to `"true"` in
`wrangler.jsonc`, so Cloudflare Workers Builds auto-deploys from `main` keep it
enabled. To disable inference on a manual deploy, use
`npm run deploy -- --var AI_ENABLED:false`. That override affects only that
deploy; set `AI_ENABLED` to `"false"` in the production config for a lasting
rollback so a later auto-deploy does not turn inference back on.

After deploying, check that `/api/auth/ok` returns `200` and that
`/api/auth-config` returns `{"googleConfigured":true}`. These checks confirm
the Worker is configured, not that Google has accepted the OAuth settings.


## Milestones

### V1 — shipped (M1–M14)

- **M1–M5:** rewrite scaffold, Cloudflare/D1/Better Auth foundation, Google sign-in, private library, bookshelf, volumes, chapters, and Tiptap editor.
- **M6–M9:** autosave, IndexedDB recovery, cross-tab editing locks, conflict recovery, manuscript export, and chapter-size safeguards.
- **M10–M12:** bounded story context, grounded Gemma inference, quotas, bilingual continuation review, citations, acceptance, rejection, and undo.
- **M13–M14:** privacy/accessibility polish, OAuth hardening, synthetic evaluation, and the 2024-versus-2026 case study.

### V2 — released (M15–M32)

- **M15–M19:** story deck foundation; character, item, and location entries; relationships; server-derived passage links; stale-source detection.
- **M20–M21:** evidence-backed entity extraction and explicit writer-approved deck suggestions with duplicate protection.
- **M22–M23:** versioned chapter and volume summaries with reviewable AI drafts and stale-source checks.
- **M24–M26:** retrieval feasibility benchmark, bounded retrieval seam, stable source IDs, no-match abstention, and safe Continue V2 adapter.
- **M27–M29:** conservative continuity review, plot-thread tracking, and deterministic story search.
- **M30–M31:** bilingual knowledge-surface polish, synthetic quality gates, and retrieval optimization decision.
- **M32:** V2 release verification and documentation.

### V3 — released (M33–M44)

- **M33:** timeline event foundation.
- **M34:** writer-approved event extraction.
- **M35:** timeline workspace.
- **M36:** timeline continuity checks.
- **M37:** relationship graph foundation.
- **M38:** bilingual relationship graph workspace.
- **M39:** relationship consistency review.
- **M40:** chapter version history.
- **M41:** readable version comparison.
- **M42:** explicit writer-confirmed chapter-version restore.
- **M43:** expanded EPUB 3 and DOCX export alongside TXT (PDF deferred).
- **M44:** V3 evaluation gate, case study update, and release notes.

V3 is complete through M44. M40–M43 are integrated in the editor and API; M33–M39 remain deterministic local foundations (timeline and relationship models plus a graph component) without production persistence routes or a mounted workspace entry point. See [V3 release notes](docs/RELEASE_V3.md).

### V4 — future outlook

V4 is unstarted. Possible future directions include wiring the local timeline and relationship foundations into persisted workspace surfaces, separately authorized embedding/Vectorize retrieval if it passes the M31 quality and cost gates, collaboration, advanced worldbuilding, style and cliché analysis, and additional publishing formats. These are ideas, not committed scope.

## History

- **2026 rewrite** — Repo owner Muhammad Sulthan Yasin Zain rewrote Inku from scratch.
- **2024 original** — Tim Atur Aja built the first hackathon prototype, preserved at tag [`v1.0.0-hackathon`](https://github.com/SulthanYasinZain/Inku/tree/v1.0.0-hackathon) (commit `0e93e0e`). The prototype code was removed from `main` in commit `698bce8`.

## Credits

**2026 rewrite:** Muhammad Sulthan Yasin Zain ([@SulthanYasinZain](https://github.com/SulthanYasinZain))

**2024 hackathon prototype:** credited as recorded in git history and the original README.

- Muhammad Sulthan Yasin Zain
- Muhammad Boby Pratama ([@MBobyPratama](https://github.com/MBobyPratama))
- Cinta Auliya Kusuma Ananda ([@CintaAuliya](https://github.com/CintaAuliya))
