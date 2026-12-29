# Scopes: the final list and why each is needed

This is the text for Google's restricted-scope review and Microsoft's publisher verification. It
lists every permission Clearbox asks for, the features that use it, and why a narrower one isn't
enough. It matches the code: `packages/providers/src/gmail/adapter.ts` and
`packages/providers/src/outlook/adapter.ts`.

**State of the freeze (2026-12-29):** the Outlook and sign-in lists are frozen. The Gmail list is
frozen apart from the calendar scope, which waits on the RSVP test (`docs/setup/rsvp-test.md`). If
answering an invitation fails under `calendar.events.owned`, the fallback is `calendar.events`. That
changes the OAuth scopes, so it needs your approval first, and then this page, the privacy policy
and the consent screen all change together.

## Sign-in (both providers)

| Scope | Why |
| --- | --- |
| `openid`, `email`, `profile` | To create the Clearbox account and sign the user in. The sign-in clients are separate from the mailbox clients, so signing in grants no mail access. |

## Gmail

### `https://www.googleapis.com/auth/gmail.modify` (restricted)

| Feature | Gmail API calls |
| --- | --- |
| Sort the inbox by what needs the user: read message metadata, the subject and a preview | `threads.list`, `threads.get`, `history.list`, `getProfile` |
| Open a conversation: the body is fetched on demand and never stored | `messages.get` |
| Search the mailbox | `threads.list` with `q` |
| Archive, mark read or unread, star, report or unmark spam, all from Clearbox | `threads.modify` |
| Reply and send | `messages.send` |
| Send later: the message waits in the user's own Drafts folder, then is sent | `drafts.create`, `drafts.send` |
| Read an invitation's calendar file to show the meeting card (read in memory, not stored) | `attachments.get` on the `.ics` part only |
| New mail arrives within seconds | `watch`, `stop` (Pub/Sub push) |

**Why not narrower scopes:**
- `gmail.readonly` can't archive, label, mark read or send.
- `gmail.metadata` gives no bodies or search, so Clearbox couldn't show a conversation, summarize it or find mail.
- `gmail.send` with `gmail.labels` and `gmail.compose` together still can't read mail.
- `gmail.modify` is the single scope that covers reading, changing labels and sending.
- Clearbox never needs `https://mail.google.com/`, which allows permanent deletion. Clearbox deletes nothing.

### `https://www.googleapis.com/auth/calendar.events.owned` (sensitive)

| Feature | Calendar API calls |
| --- | --- |
| Show whether an invitation is on the user's calendar, and its current time | `events.list` by iCalendar UID |
| Answer an invitation: Accept, Maybe or Decline. Only the user's own response is changed | `events.patch` with `attendeesOmitted` |
| Add a meeting found in an email to the user's own calendar, with nobody invited | `events.insert` |

**Why not narrower or wider scopes:** `calendar.events.owned` limits Clearbox to events on calendars
the user owns, which is all these features need. `calendar.readonly` can't answer or add.
`calendar.events` would cover other people's calendars that are shared with the user, and Clearbox
doesn't need those.

## Outlook (Microsoft Graph, delegated)

| Permission | Features |
| --- | --- |
| `offline_access` | Keep syncing while the user is away, using a refresh token stored encrypted. |
| `User.Read` | The mailbox's address and display name. |
| `Mail.ReadWrite` | Read mail, move to archive or junk, mark read, flag, and keep scheduled messages in Drafts. |
| `Mail.Send` | Reply, send and send later. |
| `Calendars.ReadWrite` | Answer invitations and add meetings to the user's own calendar. |

Graph has no read-only option that still allows moving and flagging, and no calendar permission
narrower than `Calendars.ReadWrite` that can answer invitations.

## Limited Use statement

> Clearbox's use and transfer to any other app of information received from Google APIs will adhere
> to the Google API Services User Data Policy, including the Limited Use requirements.

In practice:
- Google data is used only to provide the features above to the user who connected the mailbox.
- It is never sold, used for ads, or used to train or improve AI models. A user's corrections
  improve sorting for that user only.
- People don't read it, except with the user's consent, for security, or as the law requires. No
  admin tool shows mail content.
- The only transfer is to OpenAI, to sort, summarize and draft for that user. Every request is sent
  with `store: false` and data sharing is off. This is disclosed in the privacy policy and in the
  app before connecting.
