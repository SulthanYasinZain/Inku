# Inku

An Indonesian- and English-language fiction editor with optional AI assistance grounded in selected passages from your saved draft.

[Case study](docs/CASE_STUDY.md) · [Evaluation](docs/EVALUATION.md) · [Product requirements](docs/PRD.md) · [Technical design](docs/TECHNICAL_DESIGN.md)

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

## History

- **2026 rewrite** — Repo owner Muhammad Sulthan Yasin Zain rewrote Inku from scratch.
- **2024 original** — Tim Atur Aja built the first hackathon prototype, preserved at tag [`v1.0.0-hackathon`](https://github.com/SulthanYasinZain/Inku/tree/v1.0.0-hackathon) (commit `0e93e0e`). The prototype code was removed from `main` in commit `698bce8`.

## Credits

**2026 rewrite:** Muhammad Sulthan Yasin Zain ([@SulthanYasinZain](https://github.com/SulthanYasinZain))

**2024 hackathon prototype:** credited as recorded in git history and the original README.

- Muhammad Sulthan Yasin Zain
- Muhammad Boby Pratama ([@MBobyPratama](https://github.com/MBobyPratama))
- Cinta Auliya Kusuma Ananda ([@CintaAuliya](https://github.com/CintaAuliya))
