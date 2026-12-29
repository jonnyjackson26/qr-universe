# Plan

Rebuild qr-universe.com as an open source project that is easy to host yourself. The old site ([qr-code-generator](https://github.com/jonnyjackson26/qr-code-generator)) stays as it is until this replaces it.

## Shape

One server does everything: the API, scan redirects, Swagger docs and the website's files. Next to it run Postgres and Supabase's auth server. Hosted on Supabase cloud, the same code uses Supabase's database and auth instead.

| Part | Choice | Why |
|---|---|---|
| API | Hono, TypeScript | One language across web, API and mobile. Docs come from the same code that checks requests |
| Data | Postgres, Drizzle migrations | Self-hosters get the same schema automatically |
| Sign-in | Supabase auth, used only through our server | Same sign-in as RNTemplate: email codes (Resend), texts (Twilio Verify), Google, Apple |
| Website | SvelteKit, built to plain files | Small, and the server can serve it |
| Mobile | Expo app from RNTemplate, in a private repo | Already has sign-in, push and store releases |

## Milestones

- [x] **1. Prove sign-in works** with the auth server alone. CI runs the whole story on every push: guest, email code, keep codes, delete account.
  - [x] Repeat on Supabase cloud: guests, texts and Google work
  - [ ] Try emailed codes and Apple with real accounts
- [x] **2. API:** codes, redirects, pictures, stats, keys, limits, cleanup, Swagger
  - [ ] Scan locations when self-hosting (needs a local IP database; Vercel and Cloudflare already send them)
- [x] **3. Website:** create, style, download, dashboard, sign up
  - [x] Put the hosted copy online at beta.qr-universe.com (`pnpm cloud`)
  - [x] Add and remove ways to sign in, on the Account page
  - [x] Apple sign-in on the website (Services ID `com.jrsjackson26.qruniverse.web`, for qr-universe.com only)
- [ ] **4. Self-host release:** a published Docker image, and someone else following the README
- [ ] **5. Launch**
  - [x] Switch qr-universe.com over
  - [ ] Archive the old site
- [ ] **6. Mobile:** create, style, share, stats, and an alert on the first scan

## Decisions

- **Codes from the old site were not moved.** They stop working when qr-universe.com switches.
- **One account, several ways in.** The same rules as RNTemplate: a method that belongs to another account is refused, never merged, and the last one can't be removed.
- **beta.qr-universe.com stays connected for good,** because codes made there have it printed inside.
- **Guests** get an account only when they make their first code. Codes pause after 5 days and are deleted at 30. Signing up brings paused ones back.
- **Signing up** uses the normal sign-in, then `POST /v1/me/claim-guest` moves the guest's codes over. It works the same for new and existing accounts and for every sign-in method.
- **Links** look like `qr-universe.com/r/abc2345`. That is short enough for a 29 x 29 code. Old `/api/scan/...` links keep working.
- **Wi-Fi codes** hold the password in the picture, because that is what phones read. They can't be edited, counted or paused.
- **Links, apps and contacts can change into one another.** Their picture only holds our link, so printed codes follow and keep their scans. Wi-Fi codes can't change to or from another type. The type and its data are always saved together.
- **Scans** store country, region, city, device, system and browser. Never the IP address. Bots and link previews don't count.
- **The auth server is never public.** Our server passes on only the calls sign-in needs, and never reveals whether an address has an account.
- **Sharing** is per QR code, by invite link. Viewers look, editors change it, admins also manage people and links (other admins too), and only the owner deletes it. Owners can't leave or hand it over, so deleting their account takes shared codes along.
- **Invite links** make viewers or editors, never admins. They last 7 days for any number of people unless you say otherwise. Opening one never lowers a role, and joining takes a tap. At most 100 people and 20 working links per code.
- **People see a name** you choose once, never your email address or phone number. Guests have to sign up to share or join.
- **Two people editing:** the last save wins.
- **History** has an entry for each thing that changed on a QR code and for people who joined, left, were removed or changed role. Everyone on the QR code sees it, for as long as the QR code exists. It's written in the same transaction as the change. The value from before is kept but not shown, so restoring can come later; for logos only that they changed. Deleting an account takes the name off its entries.
- **API keys** can manage codes, people and invite links, as far as their person's role goes. Read-only keys can't see invite links, because a link lets people in. No key can touch the account's sign-in or other keys.
- **Hosting:** Vercel for the website and API, a new Supabase cloud project for data and sign-in. Vercel's free plan is for non-commercial use, so upgrade or move before charging for anything.
- **Settings live in this repo.** `supabase/config.jsonc` and `vercel.json` hold them, and `pnpm cloud` applies them.
- **Everything is free** for now.
