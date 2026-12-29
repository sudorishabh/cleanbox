# Microsoft: sign-in and Outlook mailboxes

One Entra app registration covers both "Sign in with Microsoft" and connecting Outlook mailboxes
(design §4). Signing in asks only for `openid email profile`; connecting a mailbox asks separately
for mail and calendar access, so a person who only signs in never grants it.

It's free. Publisher verification (needed before people outside your own organization see the app
without an "unverified" warning) needs a free Microsoft partner ID, and isn't needed for local use.

## 1. Register the app

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com) → **Identity** →
   **Applications** → **App registrations** → **New registration**. A personal Microsoft account works:
   it gets a default directory.
2. **Name:** Clearbox (local). **Supported account types:** "Accounts in any organizational directory
   and personal Microsoft accounts". Leave `MS_TENANT=common` for that; set a tenant id to allow only
   one organization.
3. **Redirect URI:** platform **Web**, `http://localhost:4000/v1/auth/microsoft/callback`. Register.
4. In **Authentication**, add a second Web redirect URI:
   `http://localhost:4000/v1/mailboxes/oauth/microsoft/callback`. Use your real API origin in place of
   `http://localhost:4000` anywhere else.
5. Copy the **Application (client) ID** into `.env` as `MS_CLIENT_ID`.

## 2. Create a client secret

**Certificates & secrets** → **Client secrets** → **New client secret**. Copy its **Value** (not its id)
into `.env` as `MS_CLIENT_SECRET`. It's shown once. Secrets expire (24 months at most): put a reminder in
your calendar, and when it runs out sign-in and Outlook sync stop with `auth-revoked` errors until you
replace it.

## 3. API permissions

**API permissions** → **Add a permission** → **Microsoft Graph** → **Delegated permissions**, and add:

| Permission | Why |
| --- | --- |
| `offline_access` | A refresh token, so sync keeps working when you're away |
| `User.Read` | The mailbox's id and address |
| `Mail.ReadWrite` | Read mail, and move, flag and mark it read when you act in Clearbox |
| `Mail.Send` | Send, reply and Send later, only when you press Send or schedule a message |
| `Calendars.ReadWrite` | RSVP and add-to-calendar (Milestone 7); asked for now so nobody consents twice |

No admin consent is needed for these in a personal or test directory: each person consents when they
connect. Don't add application (non-delegated) permissions; Clearbox never uses them.

## 4. Connect an Outlook mailbox

Restart `pnpm dev` (the API and the worker both read `MS_*`), open http://localhost:3000, choose
Outlook and allow access. Clearbox refuses a connection without `Mail.ReadWrite` and `Mail.Send`.

What happens next is the same as for Gmail (see the README), with Outlook's own words for it:
- **Sync** reads the last `INITIAL_SYNC_DAYS` days, grouping messages into conversations by Outlook's
  `conversationId`. Drafts, Junk Email and Deleted Items are left out of the first read.
- **Changes in Outlook show within about a minute.** The worker follows the Inbox, Archive, Junk Email,
  Sent Items and Deleted Items folders with delta links every minute. Changes to mail older than the
  sync window aren't followed. If Microsoft no longer has the delta state, the worker re-reads the
  window.
- **Edits here reach Outlook.** Done moves the conversation's inbox messages to **Archive** and Reopen
  moves them back; marking spam moves them to **Junk Email**. Sent mail stays in Sent Items, and
  Deleted Items is left to you. Star flags the newest message; removing it clears every flag in the
  conversation. Read and unread match.
- **Send and reply** go through a draft that is sent at once, so replies keep Outlook's threading.
  **Send later** keeps the message in your **Drafts** until its time, like Gmail.
- **Meeting invitations** are recognized (Outlook delivers them as event messages). Answering them
  and adding events arrive in Milestone 7.
- **Disconnecting** deletes everything Clearbox kept. Microsoft has no way for an app to revoke its
  own access without signing you out everywhere, so to remove Clearbox's access too, open
  [your account's app permissions](https://account.live.com/consent/Manage) (personal) or
  [My Apps](https://myapps.microsoft.com) (work or school) and remove it.

## 5. Outlook push (optional, off by default)

Polling needs nothing extra. Push makes changes show in seconds, but Microsoft Graph only posts to a
public HTTPS address, so it's for a deployed API (or a tunnel you trust):

1. Set `PUBLIC_WEBHOOK_BASE_URL` to the API's public origin, for example `https://api.example.com`,
   in the API's and the worker's environment, and restart both.
2. Each Outlook mailbox subscribes when it connects. Graph first checks the address by posting a
   `validationToken` to `/v1/webhooks/graph` and `/v1/webhooks/graph/lifecycle`, which the API echoes.
3. Every notification carries a random `clientState` made for that subscription; the API keeps only
   its hash and drops notifications that don't match. A notification only queues the same delta read
   the poll does.
4. Subscriptions last just under 7 days. The worker renews any that end within 2 days every night,
   and the lifecycle endpoint renews or recreates one when Graph asks, and catches up after missed
   notifications. The minute poll keeps running as a safety net.
