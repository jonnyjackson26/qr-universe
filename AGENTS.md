# Notes for coding agents

- **Never start a production mobile build or store release without Jonny's explicit yes for that build.** That covers `npm run prod-build`, `npm run deploy`, `npm run release` and the production workflows in the mobile repo.
- Don't change the live Supabase or Vercel projects by hand. Put changes in migrations or files here, so self-hosters get the same.
- Never edit a migration that has been pushed. Change `apps/api/src/db/schema.ts` and run `pnpm db:generate`.
- Tables belong in the `app` schema. `public` is reachable from the internet on Supabase cloud.
- The auth server stays private. If sign-in needs another auth call, add that exact call to the list in `apps/api/src/auth/proxy.ts`.
- This repo is public. No secrets, and nothing copied from RNTemplate beyond the sign-in code already here.
- Before pushing: `pnpm typecheck && pnpm test`. CI also runs sign-in against the real auth server.
- Read [PLAN.md](PLAN.md) for the decisions so far.
