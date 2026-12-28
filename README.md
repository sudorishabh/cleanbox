# Clearbox

One inbox for Gmail and Outlook, sorted by what needs you. See
[`docs/PHASE2_DESIGN.md`](docs/PHASE2_DESIGN.md) for the architecture, schema and milestones.

## Layout

| Path | What it is |
| --- | --- |
| `apps/web` | Next.js app. Runs on mock data unless `NEXT_PUBLIC_USE_MOCK=false`. |
| `apps/api` | Fastify API: sign-in, sessions, and (from Milestone 2) mail. |
| `apps/worker` | BullMQ jobs: sync, classification, timers and maintenance. |
| `packages/db` | Drizzle schema and migrations. |
| `packages/shared` | Code shared across apps, including the encryption helpers. |
| `packages/ai` | The only code that talks to OpenAI. For now, the guard that allows only unstored Responses API calls. |

## Run it locally

Needs Node 24, pnpm 11 and Docker.

```bash
pnpm install
pnpm setup:env        # creates .env and generates the local encryption keys
docker compose up -d  # Postgres 16 and Redis 7
pnpm db:migrate
pnpm dev              # web on :3000, API on :4000, worker
```

To run only the mock demo, with no Docker or API, use `pnpm dev:web`.

### Sign in for real

1. In `.env`, set `NEXT_PUBLIC_USE_MOCK=false`.
2. Create OAuth clients and put their ids and secrets in `.env`. You can set up just one of them.
   - **Google** (`GOOGLE_LOGIN_CLIENT_ID`, `GOOGLE_LOGIN_CLIENT_SECRET`): a "Web application" client in Google Cloud.
     Its authorized redirect URI is `http://localhost:4000/v1/auth/google/callback`.
   - **Microsoft** (`MS_CLIENT_ID`, `MS_CLIENT_SECRET`): an Entra app registration for "Accounts in any
     organizational directory and personal Microsoft accounts". Its Web redirect URI is
     `http://localhost:4000/v1/auth/microsoft/callback`.
3. Restart `pnpm dev` and open http://localhost:3000.

Signing in asks only for `openid email profile`. Mailbox access is a separate consent, from Milestone 2.
Until then the inbox shows sample mail, with a "Demo data" banner.

An account is joined automatically only by verified email on both sides, which in practice means
never. To use both Google and Microsoft, sign in with one and use **Settings → Sign-in → Link**.
A Microsoft sign-in whose email already has an account is refused with that advice.

### Session secret rotation

Move the current `SESSION_SECRET` to `SESSION_SECRET_PREVIOUS`, set a new `SESSION_SECRET`
(`pnpm --filter @clearbox/shared gen-key`), and restart. Existing sessions keep working and move to
the new secret on their next request. Remove `SESSION_SECRET_PREVIOUS` after 30 days.

## Tests

```bash
pnpm typecheck && pnpm lint
pnpm test        # unit tests; database tests run when TEST_DATABASE_URL is set
TEST_DATABASE_URL=postgres://clearbox:clearbox@localhost:5432/clearbox_test pnpm test
pnpm test:e2e    # Playwright against the mock app
```

Integration tests use the `clearbox_test` database (created by Docker on first start) and Redis
database 15. They refuse to reset any database whose name doesn't end in `_test`.
