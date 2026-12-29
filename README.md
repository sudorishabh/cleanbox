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
| `packages/providers` | Mail provider adapters for Gmail and Outlook, held to one contract test suite. Metadata on sync, bodies on demand. |
| `packages/mail` | Sync: token refresh, encrypted thread storage, signal-based sorting and the body cache. |
| `packages/ai` | The only code that talks to OpenAI: prompts, schemas, and the guard that allows only unstored Responses API calls. |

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

`pnpm db:migrate` reads `.env`. If your database was created before Milestone 8, it first encrypts
the meeting text, action items and category reasons already stored, so `CONTENT_ENCRYPTION_KEYS`
must be set. It stops with a message if it isn't.

### Sign in for real

1. In `.env`, set `NEXT_PUBLIC_USE_MOCK=false`.
2. Create OAuth clients and put their ids and secrets in `.env`. You can set up just one of them.
   - **Google** (`GOOGLE_LOGIN_CLIENT_ID`, `GOOGLE_LOGIN_CLIENT_SECRET`): a "Web application" client in Google Cloud.
     Its authorized redirect URI is `http://localhost:4000/v1/auth/google/callback`.
   - **Microsoft** (`MS_CLIENT_ID`, `MS_CLIENT_SECRET`): an Entra app registration for "Accounts in any
     organizational directory and personal Microsoft accounts". Its Web redirect URI is
     `http://localhost:4000/v1/auth/microsoft/callback`. The same app connects Outlook mailboxes:
     [docs/setup/microsoft.md](docs/setup/microsoft.md) walks through both.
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
4. **Restart `pnpm dev`.** The API and the worker both read the client, and the worker must be
   running for sync, edits and Send later to reach Gmail.
5. **Connect.** Open http://localhost:3000, choose Gmail and allow access. Google warns that it
   hasn't verified the app: choose **Continue**, and leave every permission ticked. Clearbox refuses a
   connection without mail access.

The first sync reads the last `INITIAL_SYNC_DAYS` (90) days. It stores each conversation's details
(sender, recipients, dates, labels) with the subject and a short preview encrypted. Message bodies
are fetched only when you open a conversation, then cached encrypted in Redis for
`BODY_CACHE_TTL_SECONDS` (15 minutes). They are never written to the database, and attachments are
never downloaded.

Keeping Clearbox and Gmail in step:
- **Changes in Gmail show within about a minute.** The worker reads each mailbox's Gmail history
  every minute (no Pub/Sub or tunnel needed locally). Archive a conversation in Gmail and it's marked
  Done here; move it back to the inbox and it reopens. If Gmail no longer has that history (about a
  week offline), the worker re-reads the last `INITIAL_SYNC_DAYS` days instead.
- **Edits here reach Gmail.** Done archives the conversation, marking spam reports it as spam (and
  changing the type back moves it to the inbox), and read and star match. Undo puts Gmail back too.
  Snooze, reminders, priority and the other types stay in Clearbox. While an edit is on its way, sync leaves that
  conversation alone so it doesn't flicker back.
- **Send and reply** go out through Gmail and land in your Sent folder; replies stay in their
  conversation.
- **Send later** saves the message in your Gmail **Drafts** and sends that draft at its time, so
  edits you make to the draft in Gmail are sent too. Cancel it from the bell menu in the header (the
  draft stays in Drafts). If you delete the draft, the send is canceled and the bell tells you. A
  send that keeps failing is retried `SEND_LATER_MAX_ATTEMPTS` (5) times over about half an hour, and
  then the bell tells you too. The worker has to be running at the send time.
- **Google expires the access of apps in Testing after 7 days.** The account then shows as
  disconnected; choose **Reconnect**, which picks up from where sync stopped.
- **Not yet:** follow-up reminders (Milestone 7, so "Remind me if no reply" is hidden).

#### Gmail push (optional, off by default)

Polling needs nothing extra. Push makes changes show in seconds, but needs a public HTTPS address for
the API and a Pub/Sub topic (Pub/Sub asks for a billing account; its volume here is tiny):

1. Create a Pub/Sub topic and give `gmail-api-push@system.gserviceaccount.com` the **Pub/Sub
   Publisher** role on it.
2. Create a service account for pushes, and a **push** subscription on the topic to
   `https://<your public API>/v1/webhooks/gmail`, with authentication on, using that service account
   and the same URL as the audience.
3. Set `GOOGLE_PUBSUB_TOPIC` (`projects/<project>/topics/<topic>`), `GOOGLE_PUBSUB_PUSH_AUDIENCE` (the
   URL) and `GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT` (its email), then restart. Mailboxes are watched when
   they connect, and the worker renews watches daily. The minute poll keeps running as a safety net.

### Connect your Outlook

Outlook uses the Microsoft app above: add the mailbox redirect URI
`http://localhost:4000/v1/mailboxes/oauth/microsoft/callback` and the Graph permissions
`offline_access`, `User.Read`, `Mail.ReadWrite`, `Mail.Send` and `Calendars.ReadWrite`, restart, and
choose Outlook. [docs/setup/microsoft.md](docs/setup/microsoft.md) has the steps and how each Clearbox
action maps to Outlook's folders and flags. Sync, edits, Send later and the minute poll work as for
Gmail above; push is optional and needs `PUBLIC_WEBHOOK_BASE_URL`, a public HTTPS address.

### Reminders and invitations

The worker checks every 30 seconds for snoozes that have ended and follow-ups that are due, so they
fire on time after a restart. "Remind me if no reply" (in the composer, or the bell on a conversation)
moves the conversation to Follow-up due and sends a notification when the time passes without a
reply. A reply resolves it.

Invitations in new mail are read from the calendar part (Gmail) or the event (Outlook). The meeting
card can answer them (Accept, Maybe, Decline) and add meetings to your calendar, and a new time or a
cancellation sends a notification. Run the RSVP test in
[docs/setup/rsvp-test.md](docs/setup/rsvp-test.md) once, so we know the Google calendar permission is
enough.

### Turn on AI sorting and writing

Without an OpenAI key, Clearbox sorts by Gmail's spam and category labels (Outlook's Junk Email folder), list headers, invitations
and receipt patterns, and hides every AI feature. With one:
- the worker classifies the conversations those signals can't sort: the type, who should reply (which
  sets Needs reply, Waiting and FYI), priority, action items and meeting times;
- the API answers on demand: thread summaries, three suggested replies, full drafts, the composer's
  rewrite tools, plain-language search ("invoices from acme last month") and the daily briefing.

OpenAI bills each call, so follow [docs/setup/openai.md](docs/setup/openai.md): it sets a spending
cap, keeps data sharing off and runs the evals before you rely on them.

- **What's sent:** never attachments, and every request uses `store: false`. Quotes and signatures
  are removed first.
  - Sorting: the sender, recipients, subject and date, the last message's own text (about 1,500
    tokens at most) and 300 characters of the message before it.
  - A summary: up to the last 6 messages, about 4,000 tokens. A suggested reply: the last message. A
    draft: the last 3 messages.
  - Search: what you typed, today's date, and your account and label names.
  - The briefing: counts, the top threads' senders, subjects and reasons, and today's meetings. No
    message text.
- **What's kept:** the category, priority, a one-line reason, action items and meetings, with token
  counts per day in `ai_usage`. A conversation is classified again only when a new message arrives.
  Summaries and suggested replies are cached in Redis, encrypted, until the next message (7 days at
  most). The briefing is stored encrypted for 7 days. Drafts and rewrites aren't kept.
- **Unsure:** below `AI_UNSURE_THRESHOLD` (0.6) the type chip asks "Is this a task?". Answering, or
  choosing another type, applies it and saves the correction. The model sees your 20 most recent
  corrections, and only yours, when it sorts your next mail.
- **Limits:** `AI_DAILY_TOKEN_LIMIT_PER_USER` caps each user's tokens per UTC day. Past it, sorting
  falls back to signals and the on-demand features say "Daily AI limit reached." On-demand AI routes
  take at most 30 requests a minute from one address.
- **Time zone:** your browser's time zone is saved when you sign in, so the briefing's "today" and
  relative dates ("Friday at 3") are read where you are.
- **The evals:** `pnpm --filter @clearbox/ai eval` scores the classifier on 50 fictional threads
  (accuracy per type, latency and cost per email). `pnpm --filter @clearbox/ai eval:summary`
  compares gpt-6-luna and gpt-6.1-sol on 30 fictional threads and writes a side-by-side sheet for
  you to judge. Both make billed calls, so neither runs in CI.

### Your data

**Settings → Your data** has two actions:
- **Download your data** builds a file with everything Clearbox stores about you, decrypted, and
  downloads it once. The worker builds it, and it waits in Redis, encrypted, for an hour at most.
- **Delete account** asks you to type "delete". It then revokes every mailbox, deletes all your
  data and clears your cached keys.

What Clearbox keeps and sends is explained at `/privacy`, and in the "How Clearbox uses your email"
panel before you connect a mailbox.

### Metrics

Set `METRICS_TOKEN` (32 or more characters; `pnpm --filter @clearbox/shared gen-key` makes one) and
restart. Then you can read two endpoints:
- the API's request counts and latency by route, at `http://localhost:4000/metrics`;
- the worker's job outcomes, durations and queue depth, at `http://127.0.0.1:9464/metrics`
  (`METRICS_PORT`).

Both need `Authorization: Bearer <token>`, and both return 404 when no token is set. They are in
Prometheus format and contain no ids or mail content. Errors go to the logs, which never include
error messages or mail content.

```bash
curl -H "Authorization: Bearer $METRICS_TOKEN" http://localhost:4000/metrics
```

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

The 50,000-email load test runs by hand, never in CI. It wipes the `_test` database it is given.
The last results are in [docs/load-test.md](docs/load-test.md).

```bash
LOAD_DATABASE_URL=postgres://clearbox:clearbox@localhost:5432/clearbox_test pnpm --filter @clearbox/api load-test
```

Integration tests use the `clearbox_test` database (created by Docker on first start) and Redis
database 15. They refuse to reset any database whose name doesn't end in `_test`.

## Security and launch

- [docs/security-checklist.md](docs/security-checklist.md): every security rule, the test that
  backs it, and the steps left before launch.
- [docs/verification/](docs/verification/): scope reasons, the demo video plan and draft security
  answers for Google's and Microsoft's reviews.
