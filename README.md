# QR Universe

Free, open source QR codes you can edit after printing. Make one without signing up, see how often it gets scanned, or do it all through an API. Host it yourself with one command.

> **Early days.** The website, API and sign-in work. The mobile app comes next. See [PLAN.md](PLAN.md).

- **Change the link, keep the print.** Codes point at a short link you control.
- **Four kinds:** links, app stores (sends iPhone and Android to the right one), contact cards and Wi-Fi.
- **Your style:** colors, dot and corner shapes, and a logo. SVG or PNG. Warns you if it may not scan.
- **Private stats:** country, city, device and browser. Never IP addresses.
- **Shared with your team:** send a link, and let people view, edit or manage a code with you.
- **No account needed to start.** Guest codes work for 5 days. Sign up any time to keep them.

## Host it yourself

You need [Docker](https://docs.docker.com/get-docker/).

```sh
git clone https://github.com/jonnyjackson26/qr-universe && cd qr-universe
./setup.sh https://qr.example.com   # or no address, to try it on this computer
docker compose up -d --build
```

Open your address to make a code, or `/docs` for the API.

**Pick the address carefully.** It is printed inside every code, so changing it later breaks codes people already printed.

**HTTPS.** Point your domain at the server, set `TRUST_PROXY=true` in `.env`, then run `docker compose --profile https up -d`. Certificates are automatic.

**Sign-in.** Guests work right away. To let people sign up, fill in one or more of these in `.env`, then run `docker compose up -d`:

| | What you need |
|---|---|
| Email codes | A [Resend](https://resend.com) key and a verified domain |
| Text codes | A [Twilio Verify](https://www.twilio.com/docs/verify) service and API key |
| Google | OAuth client IDs |
| Apple | An Apple developer account |

**Privacy and terms.** The pages in `apps/web/src/routes/privacy` and `terms` describe the hosted copy at qr-universe.com. Write your own before you let other people use yours.

**Updating.** `git pull && docker compose up -d --build`. The database updates itself.

**Backups.** Everything is in the database:

```sh
docker compose exec -T db pg_dumpall -U postgres > backup.sql
```

## Use the API

Create a key in your account, then:

```sh
curl https://qr-universe.example/v1/qr-codes \
  -H "Authorization: Bearer qru_..." -H "Content-Type: application/json" \
  -d '{"type": "url", "data": {"url": "https://example.com/menu"}, "style": {"dots": "rounded"}}'
```

Every endpoint is listed at `/docs`, and the raw spec is at `/openapi.json`.

## Work on it

Needs Node 22.18+, pnpm and Postgres.

```sh
pnpm install
pnpm typecheck
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test
```

To try the whole thing with real sign-in, and see the emails it sends at http://localhost:8025:

```sh
./setup.sh
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build --wait
pnpm smoke
```

Changed `apps/api/src/db/schema.ts`? Run `pnpm db:generate` and commit the new migration. Never edit an old one.

| Folder | What's in it |
|---|---|
| `apps/api` | The server: API, scans and sign-in |
| `apps/web` | The website, built to plain files |
| `packages/qr` | Draws codes. Shared by the API, website and app |
| `scripts/cloud.ts` | Sets up the hosted copy on Supabase and Vercel. Self-hosters can skip it |

[MIT](LICENSE)
