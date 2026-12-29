# Load test: a 50,000-email mailbox

Milestone 8 asked whether Clearbox handles a mailbox of 50,000 emails. This is the report.

## What was run

`apps/api/scripts/load-test.ts` builds one user with one Gmail mailbox and reads 50,000 generated
emails through a fake provider, so it makes no live calls. It then:

1. runs the first sync page by page, the way the worker does (`runSyncJob`, 50 threads a page, 4 in parallel);
2. calls the real API routes with a signed-in session, 30 times each after a warm-up: the inbox list, two
   filters, the folder counts, and the tenth page reached by following cursors;
3. builds an export as the worker does, then downloads it once;
4. reads the database size per table.

The mail is made up but shaped like real mail. Threads have one to five messages, 30% are newsletters,
20% are unread, 10% have an attachment, and they are spread over 90 days, from 1,500 people and 80
lists. A fixed seed keeps runs comparable. AI was off, so threads were sorted by signals only. Classifying
with the model needs live calls and was not part of this test.

To run it again (it wipes the database you give it, which must be named `*_test`):

```sh
LOAD_DATABASE_URL=postgres://clearbox:clearbox@localhost:5432/clearbox_test \
LOAD_REDIS_URL=redis://localhost:6379/15 pnpm --filter @clearbox/api load-test
```

`LOAD_EMAILS` changes the size.

## Results

Run on 2026-12-29 on a Windows 11 laptop with Node 24.15. Postgres 16 and Redis ran in Docker on the
same machine.

| Step | Result |
| --- | --- |
| First sync, total | 163.1 s (306 emails/s) for 50,000 emails in 21,148 threads |
| First sync, one page of 50 threads | p50 377 ms, p95 458 ms, max 542 ms |
| Inbox, first page (50) | p50 67 ms, p95 87 ms, max 88 ms |
| Inbox, unread only | p50 37 ms, p95 41 ms, max 50 ms |
| Inbox, one sender | p50 66 ms, p95 90 ms, max 91 ms |
| Folder counts | p50 27 ms, p95 38 ms, max 44 ms |
| Inbox, tenth page (5 runs) | 51 ms |
| Export, build | 3.4 s, heap grew by 116 MB |
| Export, stored in Redis (gzip, encrypted) | 6.5 MB |
| Export, download | 284 ms, 49.6 MB of JSON |
| Database size | 57.6 MB |
| Table `messages` | 25.8 MB |
| Table `threads` | 9.5 MB |
| Table `classifications` | 6.5 MB |

## What it means

**The inbox stays fast.** Every list and count call stays under 100 ms at p95 with 21,000 threads, and
paging deep costs no more than the first page, because the list pages with a cursor instead of an
offset. The goal was a p95 under 300 ms, so there is headroom.

**Gmail, not Clearbox, sets how long a first sync takes.** The provider in this test answered at once, so
the 163 s is all Clearbox's own work: writing rows and encrypting subjects and previews. With real Gmail,
each thread is one `threads.get` call. Gmail's per-user quota, which was 15,000 units a minute when this
was written, at 10 units a call, allows about 1,500 threads a minute. So 21,000 threads take about
14 minutes, roughly five times this run. The sync shows its progress and runs page by page, so a slow
sync doesn't block anything. Also, the first sync reads only the last `INITIAL_SYNC_DAYS` (90), so few
real mailboxes bring 50,000 emails into it.

**Exports are built in memory, and the worker builds one at a time.** 50,000 emails need about 120 MB
of heap and 3.4 s. The export queue runs with concurrency 1, so at most one export is in memory at once.
Gzip shrinks the 49.6 MB file to 6.5 MB in Redis, and it is deleted when downloaded or after an hour.
If mailboxes ten times this size become common, the export should stream to the file instead. That is
not needed now.

**Storage is about 1.2 KB per email.** This covers metadata, the encrypted subject and preview, and the
indexes. Bodies and attachments are never stored. 1,000 users with mailboxes this full would need about
58 GB. That number matters when choosing hosting.

## Not covered

- AI classification and the morning briefing need live OpenAI calls, which this test does not make.
  The AI evals measure them separately once there is OpenAI credit.
- Many users syncing at once. The worker caps parallel work per queue (sync 4, classify 4, send 2, export 1), so load
  grows in steps rather than all at once. A multi-user test belongs with the hosting choice.
- Incremental sync, which reads only changed threads and is far smaller than a first sync.
