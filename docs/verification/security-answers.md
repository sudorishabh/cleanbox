# Security questionnaire: draft answers

Draft answers to the questions that come up in Google's restricted-scope review and the CASA
assessment (based on OWASP ASVS), and in Microsoft publisher verification. Each answer points to
the evidence in `docs/security-checklist.md`. Items in [brackets] depend on hosting or the company,
and you fill them in.

## The application

**What does the app do, and who is it for?**
Clearbox is a web email dashboard for people with one or more Gmail or Outlook mailboxes. It sorts
mail by what needs a reply, tracks follow-ups and meetings, and uses AI to summarize threads and
draft replies the user reviews.

**Where does it run?**
A Next.js web app, an API (Fastify) and a background worker (BullMQ), with PostgreSQL and Redis.
[Hosting provider and region.] All traffic uses HTTPS. The API refuses to start in production
without secure cookies.

## Data handling

**What Google user data is stored, and where?**
- Message metadata: sender, recipients, dates, labels, and attachment names and sizes.
- Each message's subject and a preview of about 200 characters, encrypted per field.
- AI results: category, priority, action items and meeting details. The parts that quote mail are
  encrypted.
- OAuth tokens, encrypted.

It is all in PostgreSQL. Bodies are fetched when a thread is opened and cached in Redis, encrypted,
for at most 15 minutes. Attachments are never stored.

**How is it encrypted?**
- At rest: AES-256-GCM at the field level, with a random 96-bit IV for each value. The AAD binds each
  value to where it belongs: a content field to its table, row and column, and a token set to its
  mailbox. A value copied elsewhere won't decrypt.
- Tokens and content use separate key rings. Both are versioned, so keys can be rotated.
- Keys come from [secret manager] through the environment and are never in the repository.
- In transit: TLS everywhere, with HSTS.

**Who can access user data?**
Only the user, through their own session. Every query is scoped to the session's user, and tests
try to reach another user's data and fail. There is no admin interface that shows mail content.
Production database access is limited to [named people] through [the host's access control].

**Is data shared with third parties?**
Only with OpenAI, to provide the AI features for that user:
- Requests go through the Responses API with `store: false`.
- Data sharing is off, and nothing is used for training.
- Code blocks every other OpenAI endpoint (Files, Batch, vector stores, Conversations, Assistants).
- OpenAI keeps requests for up to 30 days for abuse monitoring, until zero data retention is
  approved.

Nothing is sold or used for advertising.

**Is user data used to train models?**
No. A user's corrections are given to the model as examples for that user's own requests only.

**How long is data kept, and how is it deleted?**
- Data is kept while the mailbox is connected.
- Disconnecting revokes the token at Google and deletes everything from that mailbox.
- Deleting the account revokes every mailbox, deletes all rows and removes the user's cached keys
  from Redis.
- Users can download all their data first. The export is built on request, kept encrypted for at
  most an hour, and deleted when it's downloaded.
- An audit log keeps account events with an HMAC reference instead of the user id, and no content.

## Application security

**Authentication and sessions**
Sign-in uses Google or Microsoft OpenID Connect with PKCE, state and a nonce, and the ID token's signature, issuer, audience and expiry are checked. Session cookies are
`__Host-`, `HttpOnly`, `Secure` and `SameSite=Lax`, and the server stores only a keyed hash of the
cookie value. Sessions expire, and session secrets can be rotated.

**CSRF, XSS and injection**
- Every state-changing request needs the app's Origin and a per-session CSRF token.
- Mail is rendered as plain text, never HTML.
- The web app sends a Content Security Policy that blocks external scripts, framing and connections
  to other hosts. The API sends `default-src 'none'`.
- All input is validated with zod.
- SQL goes through a query builder with bound parameters, and the AI never writes queries.

**Rate limiting and abuse**
There are limits on every route, with tighter ones on sign-in, export and deletion. Webhook bodies
are size-limited, and Gmail push messages are checked against Google's signed token.

**Logging and monitoring**
- Structured logs hold ids, counts, durations and error codes.
- A redaction list in both apps removes subjects, previews, bodies, addresses and tokens, and tests
  check it.
- Error messages are not logged, because they can quote input.
- Metrics (request rates, latency, job outcomes, queue depth) are served on a token-protected
  `/metrics`. Their labels contain no ids.

**Dependency and vulnerability management**
- Dependabot runs weekly for npm and GitHub Actions.
- CI runs `pnpm audit --prod --audit-level high` on every push.
- The lockfile is frozen and the Node version is pinned.
- CI runs typecheck, lint, unit and integration tests, and browser tests, with no calls to live
  services.

**Prompt injection**
Email text goes to the model as quoted, untrusted data, and the output must match a fixed schema.
The model has no tools and can't act. Its output is a category, a filter or a draft the user
reviews before anything is sent.

## Operations

**Incident response**
[Name and contact of the person responsible.] If user data might be exposed:
1. Revoke the affected tokens (disconnect at the provider).
2. Rotate the encryption and session keys. Both rings take a new version without downtime.
3. Tell affected users within [72 hours] and Google as its terms require.

**Backups**
[Host's managed Postgres backups, encrypted, with retention of N days.] Backups hold the same
encrypted fields as the database.

**Penetration testing**
The CASA assessment, done by an authorized lab. [Lab and date once booked.]
