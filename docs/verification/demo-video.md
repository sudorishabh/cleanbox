# Demo video for Google verification

Google asks for an unlisted YouTube video that shows the OAuth flow and how the app uses each
requested scope. Record it against the production domain once hosting exists. It should run about
4–6 minutes, with no cuts inside the consent flow.

## Before recording

- Use a test Google account with some ordinary mail. Don't use real personal mail.
- Send that account a calendar invitation from a second Google account, so step 7 has one.
- Set the browser language to English, and zoom so the address bar is readable.
- Have the Cloud Console OAuth client ID ready to show.

## Shot list

The steps are in recording order.

1. **The app and its policy.** Open the public homepage, then `/privacy`. Scroll past "What we
   access" and "How AI uses your email". The homepage doesn't exist yet: it is on the launch list in
   `docs/security-checklist.md`.
2. **Sign in.** Click "Continue with Google". Sign-in asks only for name and email.
3. **Before connecting.** On the "Allow Clearbox to use Gmail" step, open "How Clearbox uses your
   email" and read it out briefly.
4. **The consent screen.** Click "Allow access". On Google's screen, **zoom into the address bar so
   the `client_id` is readable** and say that it matches the client ID in the project. Show the app
   name, then the two permissions: Gmail and calendar events on calendars you own. Grant them.
5. **`gmail.modify`: reading.** The first sync runs and the inbox appears, sorted into Needs reply,
   Waiting and FYI. Open a conversation: the body is loaded now. Search for a word.
6. **`gmail.modify`: changing and sending.** Archive a thread, then show it archived in Gmail.
   Reply to a thread and show the reply in Gmail's Sent. Schedule a message with Send later and show
   it waiting in Gmail's Drafts.
7. **`calendar.events.owned`.** Open the invitation and click Accept. In the sender's Google
   Calendar, show the response as "Yes". On a meeting found in an email's text, click "Add to
   calendar" and show it in Google Calendar.
8. **AI, briefly.** Open a thread summary and a suggested reply. Say that the text goes to OpenAI
   with storage off, only for this user.
9. **Taking data and deleting it.** In Settings → Your data, download the export. Then disconnect the
   mailbox and show that Clearbox no longer appears under Google Account → Security → Third-party
   access.

## Narration

Speak plainly, and for each permission say the feature that needs it, in the same words as
`docs/verification/scopes.md`.
