# Inku

An AI writing companion that remembers your story.

[Product requirements](docs/PRD.md) · [Technical design](docs/TECHNICAL_DESIGN.md)

## Quickstart

```sh
npm install
npm run db:migrate:local
npm run dev
```

Use Node 26 and open <http://localhost:5173>. Before starting the dev server, copy
`.dev.vars.example` to `.dev.vars` and set `BETTER_AUTH_SECRET` to a fresh random
value (generate one with `npx auth secret`). Never commit `.dev.vars`. Leave the
Google credentials blank to run locally with sign-in disabled.

To enable Google sign-in, use a Google OAuth web client with these authorized
redirect URIs and set both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`:

- `http://localhost:5173/api/auth/callback/google`
- `https://inku.mavetro.tech/api/auth/callback/google`

Run `npm run verify` to test and build. After building, preview the production
configuration with `npx wrangler deploy --dry-run --var BETTER_AUTH_URL:https://inku.mavetro.tech`.

For a production release, set the three auth secrets separately with
`npx wrangler secret put <NAME>` (use a different auth secret from local dev).
Apply schema changes explicitly with `npm run db:migrate:remote`, then use
`npm run deploy`. That script overrides the localhost `BETTER_AUTH_URL`
binding with the production URL, which the Worker uses for Google callbacks
and secure cookies.

## History

- **2026 rewrite** — Repo owner Muhammad Sulthan Yasin Zain rewrote Inku from scratch.
- **2024 original** — Tim Atur Aja built the first hackathon prototype, preserved at tag [`v1.0.0-hackathon`](https://github.com/SulthanYasinZain/Inku/tree/v1.0.0-hackathon) (commit `0e93e0e`). The prototype code was removed from `main` in commit `698bce8`.

## Credits

**2026 rewrite:** Muhammad Sulthan Yasin Zain ([@SulthanYasinZain](https://github.com/SulthanYasinZain))

**2024 hackathon prototype:** credited as recorded in git history and the original README.

- Muhammad Sulthan Yasin Zain
- Muhammad Boby Pratama ([@MBobyPratama](https://github.com/MBobyPratama))
- Cinta Auliya Kusuma Ananda ([@CintaAuliya](https://github.com/CintaAuliya))
