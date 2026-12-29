# The RSVP test (Milestone 7)

Clearbox asks Google for `calendar.events.owned`, the narrowest calendar scope that might be enough
to answer invitations. Only a real invitation shows whether it is. This test settles it before the
scope list is frozen (design §9, decision 2). It takes about 20 minutes and costs nothing.

## What you need

- Clearbox running locally (`docker compose up -d`, then `pnpm dev`), with the worker running.
- Your Gmail connected, and your Outlook connected if you want to test both. Both were connected with
  the calendar permission, so you don't need to reconnect.
- A **second account** to send invitations from: any Google account that isn't connected to
  Clearbox. A second Outlook or Microsoft account is useful for the Outlook half.

Google adds an invitation from another Google account to your calendar on its own. That is the usual
case, so start with it.

## Gmail

1. In the second account's Google Calendar, create an event for tomorrow and invite your connected
   Gmail address. Save and send.
2. Within about a minute the invitation appears in Clearbox. Open it: the card says **Invitation**
   (no AI badge), with the time, place and **Accept**, **Maybe** and **Decline**.
3. Click **Accept**. Expect "RSVP sent: Going". In the second account, open the event and check that
   your address shows as going.
4. Click **Maybe**, then **Decline**, and check the second account each time ("Maybe", then "No").
5. Change the event's time in the second account and save. Within about a minute the card says
   "Moved from …" and a notification says the meeting changed.
6. Delete the event in the second account and send the cancellation. The card shows **Canceled**,
   with one notification.

## Outlook

Repeat steps 1 to 6, inviting your connected Outlook address. Outlook answers through the event in
your Outlook calendar, so it doesn't depend on the Google scope.

## Add to calendar

On a meeting the AI found in the text of an email (it has the AI badge), click **Add to calendar**.
It appears in your own calendar with nobody invited. Clicking again doesn't add a second copy.

## What to tell me

For each of Accept, Maybe and Decline, on Gmail and on Outlook: did it work, or what did the card
say? The messages map to causes:

| Message on the card | What it means |
| --- | --- |
| "Clearbox can't reach this calendar…" | Google refused with 403: `calendar.events.owned` isn't enough to answer. I'll ask you before switching to `calendar.events`, because that changes the OAuth scopes. |
| "This invitation isn't on your calendar…" | Google hasn't put the event in your calendar (common when the invitation comes from outside Google). Try an invitation from a Google account. |
| "Reconnect this mailbox…" | The grant was revoked or expired. Reconnect and try again. |
| "Couldn't reach your calendar…" | A passing error at Google or Microsoft. Try again. |

## Timers after a restart

1. Open a conversation where you sent the last message. In the toolbar, click the bell
   (**Set follow-up**) and choose **1 day**.
2. Stop `pnpm dev`. Make the reminder due now:
   ```bash
   docker compose exec postgres psql -U clearbox -d clearbox -c "update follow_ups set due_at = now() where state = 'pending'"
   ```
3. Start `pnpm dev` again. Within 30 seconds the conversation moves to Follow-up due and a
   notification appears. Snoozes work the same way: they wake within 30 seconds of their time,
   restart or not.
