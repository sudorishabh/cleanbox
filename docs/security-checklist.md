# Security checklist

The launch checklist for Clearbox, as of Milestone 8 (2026-12-29). Each item names the design
rule it comes from (`PHASE2_DESIGN.md` §7 unless stated) and the evidence: a test that fails if the
rule breaks, or the code that enforces it.

- **Done**: in place and covered by the evidence named.
- **You**: an account setting or decision that only you can make. The step to take is given.
- **Later**: planned for after this milestone, with the reason.

CI runs every test named here on every push (`.github/workflows/ci.yml`). None of them call
Google, Microsoft or OpenAI.

## AI provider

| Item | State | Evidence |
| --- | --- | --- |
| Every OpenAI request is `POST /v1/responses` with `store: false` | Done | `packages/ai/src/responses-only-fetch.ts` blocks anything else before it leaves the process. `responses-only-fetch.test.ts` shows that a request with `store` missing or `true`, another path (Files, Batch, vector stores, Conversations, Assistants, a stored response), another host, or a field pointing at stored state (`previous_response_id`, `conversation`, `file_id`, `vector_store_ids`) is refused. It also shows the error never repeats request content. |
| Only `packages/ai` talks to OpenAI, and only through the Responses API | Done | Root `eslint.config.mjs`: `no-restricted-imports` keeps the SDK out of other packages, and in `packages/ai` lint rules ban Files, Uploads, Batches, vector stores, Conversations, Assistants, Chat Completions, `previous_response_id` and `store: true`. The one client is built in `packages/ai/src/provider.ts` with the guarded fetch. |
| GPT-6 Astra is not used | Done | Models are `gpt-6-luna` and `gpt-6.1-sol` only (`packages/ai/src/config.ts`, with tests in `config.test.ts`). |
| **Data sharing with OpenAI is off** | **You** | In the OpenAI dashboard, under Settings → Organization → Data controls, check that sharing inputs and outputs with OpenAI is off. It is off by default for API organizations. Check it when you create the key (`docs/setup/openai.md`). |
| Zero data retention | **You** | Apply in the OpenAI dashboard and ask them to confirm it covers both models. Until it's approved, the privacy policy says OpenAI keeps requests for up to 30 days for abuse monitoring. |
| The LLM never writes SQL | Done | The model only fills fixed JSON schemas: a category, a filter, a draft. Search names are matched to ids in code afterwards (`packages/ai/src/features/features.ts`, "the LLM never writes SQL"). No code path runs model text as a query. |
| One user's data never improves results for another | Done | Corrections are read for the signed-in user only. `packages/mail/test/ai.test.ts` covers this: "shows the model only this user's corrections". Nothing is fine-tuned or shared across accounts. |
| Prompt injection can't act | Done | Email text goes in as quoted, untrusted data, and output must match the schema. The model has no tools. Its output is a category, a suggestion or a draft the user reviews. |

## Data at rest

| Item | State | Evidence |
| --- | --- | --- |
| OAuth tokens encrypted with AES-256-GCM, a fresh IV per write, and the mailbox id as AAD | Done | `packages/shared/src/crypto`. Tests cover round trips, a fresh IV, no plaintext in the stored bytes, failure when a value is moved to another row or tampered with, and no key material in errors. |
| Subjects and previews encrypted per field with a separate content key | Done | `packages/mail/src/store.ts`. `sync.test.ts` and `export.test.ts` check that the stored bytes don't contain the plaintext. |
| Meeting titles, locations and join links, action items, and classification reasons encrypted | Done (new in M8) | `packages/db/src/sealed.ts`. The plain columns were dropped by migrations 0005–0006. `pnpm db:migrate` encrypts existing rows first (`seal-legacy.ts`), and migration 0006 refuses to run while any row is still plain (`seal-legacy.test.ts`). |
| Keys come from the environment, never the repo | Done | `.env*` is git-ignored except `.env.example`, which has no values. Each app's config refuses keys that aren't 32 bytes and never echoes them (`apps/api/src/config.test.ts`). |
| Keys come from a secret manager in production | **You** | Comes with the hosting choice (design §8, item 7). The apps read keys from the environment, which the host's secret manager fills. |
| Attachments are never stored | Done | Only each attachment's name, type and size is kept (`AttachmentMeta` in `packages/db/src/schema/mail.ts`). No code downloads attachment content. |
| Bodies are never stored in Postgres | Done | Bodies are fetched when a thread opens and cached encrypted in Redis for `BODY_CACHE_TTL_SECONDS` (900). `sync.test.ts`: "caches bodies encrypted in Redis". |
| Email HTML can't run in the app | Done | Bodies are converted to plain text in the provider adapter (`html-to-text`) and rendered as text by React. No mail HTML reaches the page. |

## Logs and errors

| Item | State | Evidence |
| --- | --- | --- |
| Request logs hold the method, route pattern and status, never the URL, query, headers or body | Done | `apps/api/src/logger.ts`. `logger.test.ts` sends an OAuth code, search text, a cookie, a bearer token and a subject, and checks that none of them is logged. |
| Mail content and secrets logged by hand are redacted, top level and nested | Done (M8) | `packages/shared/src/log.ts` is the redact list for both apps. Tests: `apps/api/src/logger.test.ts` and `apps/worker/src/logger.test.ts`. |
| Error messages never reach the logs | Done | Both apps log an error's type, code and stack frames only. The message can quote input. |
| Error tracking without a third party | Done (M8) | Errors go to the structured logs. `/metrics` on the API and the worker counts requests, failures and durations (see below). |

## Web and API

| Item | State | Evidence |
| --- | --- | --- |
| Cookies are `__Host-`, `HttpOnly`, `Secure` and `SameSite=Lax` in production, and the API refuses to start otherwise | Done | `apps/api/src/config.ts`. `config.test.ts`: "starts in production with https, secure cookies and a proxy setting". |
| Mutations need the web app's Origin and the session's CSRF token | Done | `apps/api/src/plugins/session.ts`. `session.test.ts`: "blocks a mutation from another origin", plus the CSRF cases. |
| Rate limits on every route, tighter on sign-in, export and deletion | Done | `@fastify/rate-limit` is global (`app.ts`), with limits per route in `routes/*`. |
| API headers: helmet with `default-src 'none'` and `frame-ancestors 'none'` | Done | `apps/api/src/app.ts`. |
| Web headers: CSP, HSTS, `nosniff`, `X-Frame-Options: DENY`, Referrer-Policy and Permissions-Policy | Done (M8) | `apps/web/next.config.ts`. `apps/web/e2e/security.spec.ts` checks the headers and walks the app with no CSP violations. Scripts allow `'unsafe-inline'`, because Next.js bootstraps with inline scripts and nonces would make every page render per request. External scripts, frames, plugins and connections to other hosts are blocked. |
| Every route and job payload is validated with zod, and webhook bodies are size-capped | Done | `routes/*` and the job types. The default body limit is 256 KB; the Gmail push is capped at 64 KB and Graph at 512 KB (`webhooks.ts`). |
| Users can only reach their own data | Done | Every query filters by the session's user. Tests that try another user's data: `threads.test.ts` ("won't touch another user's threads"), `write.test.ts` ("refuses a mailbox or thread of another user"), `assist.test.ts` ("refuses another user's thread"), `meetings.test.ts` and `auth.test.ts`. |
| `/metrics` is private | Done (M8) | Off unless `METRICS_TOKEN` (at least 32 characters) is set. It needs `Authorization: Bearer`, which is compared in constant time. Labels hold route patterns, never ids. The worker's port binds to 127.0.0.1 outside production. Tests: `apps/api/test/metrics.test.ts` and `apps/worker/src/metrics.test.ts`. |

## Your data

| Item | State | Evidence |
| --- | --- | --- |
| Disconnect stops push, revokes access at the provider, and deletes the mailbox and everything from it | Done | `apps/api/src/mail/revoke.ts`, plus the cascade. `mailboxes.test.ts`. |
| Delete account: every mailbox revoked, the user deleted (cascade), Redis keys purged, an audit entry with an HMAC reference only | Done (M8) | `DELETE /v1/me` with `{confirm: true}` (`routes/account.ts`) and `forgetUser` (`packages/mail/src/forget.ts`). Tests: `account.test.ts` and `forget.test.ts`. In Settings → Your data, you type "delete" to confirm. |
| Export: everything Clearbox stores, decrypted, downloadable once | Done (M8) | `POST /v1/me/export`, then `GET /v1/me/export/:id/file`. The file is built by the worker and kept gzipped and encrypted in Redis for one hour at most, then deleted when downloaded. It never includes tokens or sync cursors. Tests: `export.test.ts` and `account.test.ts`. |

## Dependencies and supply chain

| Item | State | Evidence |
| --- | --- | --- |
| `pnpm audit --prod --audit-level high` in CI | Done | The `audit` job in `ci.yml`. On 2026-12-29: no known vulnerabilities. |
| Dependabot for npm and GitHub Actions, weekly | Done | `.github/dependabot.yml` |
| Lockfile and pinned Node | Done | `pnpm install --frozen-lockfile` in CI, and `.nvmrc` (24). |
| CI makes no live API calls | Done | Sign-in tests use locally signed tokens, providers and the model are fakes, and the web tests run the mock build. |

## Scopes

| Item | State | Evidence |
| --- | --- | --- |
| Gmail: `gmail.modify` (required) and `calendar.events.owned` | **You** (to freeze) | `packages/providers/src/gmail/adapter.ts`. Freezing waits on the RSVP test in `docs/setup/rsvp-test.md`. If an RSVP fails under `calendar.events.owned`, the fallback is `calendar.events`, and I'll ask before changing it. |
| Outlook: `offline_access`, `User.Read`, `Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite` | Done | `packages/providers/src/outlook/adapter.ts` |
| Sign-in: `openid email profile` only | Done | The sign-in clients are separate from the mailbox clients (design §8). |

## Before public launch

| Item | State | Note |
| --- | --- | --- |
| Google brand verification, restricted-scope review and the CASA assessment | **You**, Later | Needed before anyone outside your test users can connect Gmail. The assessment is usually paid (design §8, item 2), so it waits on your go-ahead. The documents are drafted in `docs/verification/`. |
| Microsoft publisher verification | **You**, Later | Free, and needs a Microsoft partner ID. |
| A public homepage on your domain that says what Clearbox does and links to `/privacy` | Later | Google's brand verification needs one. `/` goes straight to sign-in today. I can build it once the domain is chosen. |
| Privacy policy reviewed by a lawyer and published | **You**, Later | The draft is served at `/privacy`. Fill in the bracketed items. |
| Hosting, HTTPS and the secret manager | **You**, Later | Comes with the hosting choice. |
