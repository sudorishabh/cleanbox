# Clearbox

One inbox for Gmail and Outlook, sorted by what needs you. See
[`docs/PHASE2_DESIGN.md`](docs/PHASE2_DESIGN.md) for the architecture, schema and milestones.

## Layout

| Path | What it is |
| --- | --- |
| `apps/web` | Next.js app. Runs on mock data unless `NEXT_PUBLIC_USE_MOCK=false`. |
| `apps/api` | Fastify API: sign-in, sessions, mailboxes and threads. |
| `apps/worker` | BullMQ jobs: sync, classification, timers and maintenance. |
| `packages/db` | Drizzle schema and migrations. |
| `packages/shared` | Code shared across apps: domain types, status rules and the encryption helpers. |
| `packages/providers` | Mail provider adapters (Gmail now, Outlook in Milestone 6). Metadata on sync, bodies on demand. |
| `packages/mail` | Sync: token refresh, encrypted thread storage, signal-based sorting and the body cache. |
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

Signing in asks only for `openid email profile`. Mailbox access is a separate consent, below.

An account is joined automatically only by verified email on both sides, which in practice means
never. To use both Google and Microsoft, sign in with one and use **Settings → Sign-in → Link**.
A Microsoft sign-in whose email already has an account is refused with that advice.

### Connect your Gmail

Gmail uses its own OAuth client, so signing in never asks for mail access. In the same Google Cloud
project:

1. **Enable the APIs.** In APIs & Services → Library, enable the **Gmail API** and the
   **Google Calendar API**.
2. **Set up the consent screen.** In Google Auth Platform: Audience **External**, publishing status
   **Testing**, and add your Gmail address under **Test users**. Under **Data access**, add
   `.../auth/gmail.modify` and `.../auth/calendar.events.owned`.
3. **Create the client.** Clients → Create client → **Web application**, with the authorized
   redirect URI `http://localhost:4000/v1/mailboxes/oauth/google/callback`. Put its id and secret in
   `.env` as `GOOGLE_MAIL_CLIENT_ID` and `GOOGLE_MAIL_CLIENT_SECRET`.
4. **Restart `pnpm dev`.** The API and the worker both read the client.
5. **Connect.** Open http://localhost:3000, choose Gmail and allow access. Google warns that it
   hasn't verified the app: choose **Continue**, and leave every permission ticked. Clearbox refuses a
   connection without mail access.

The first sync reads the last `INITIAL_SYNC_DAYS` (90) days. It stores each conversation's details
(sender, recipients, dates, labels) with the subject and a short preview encrypted. Message bodies
are fetched only when you open a conversation, then cached encrypted in Redis for
`BODY_CACHE_TTL_SECONDS` (15 minutes). They are never written to the database, and attachments are
never downloaded.

What to expect until later milestones:
- **Google expires the access of apps in Testing after 7 days.** The account then shows as
  disconnected; choose **Reconnect**.
- **New mail arrives with Sync now** (the sync indicator in the header, or Settings → Accounts).
  Push updates come in Milestone 3.
- **Edits stay in Clearbox.** Done, snooze, read, star, type and priority are saved and survive a
  sync, but Gmail doesn't see them until Milestone 3. After Sync now, Gmail's read and star state wins.
- **Sorting uses signals only**: Gmail's spam and category labels, mailing-list headers, calendar
  invites and receipt patterns. AI sorting comes in Milestone 4. The briefing, meetings, follow-ups,
  weekly charts and AI writing stay empty until their milestones.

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
