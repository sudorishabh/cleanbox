# Classification eval

Measures the classifier on fictional, labeled threads (design §10). It calls OpenAI with your key, so it costs a little each run and **never runs in CI**. CI checks only the fixtures and the scoring code.

```sh
pnpm --filter @clearbox/ai eval                   # both prompts, all fixtures
pnpm --filter @clearbox/ai eval --limit 5         # a cheap smoke test
pnpm --filter @clearbox/ai eval --variant base    # the current prompt only
```

It reads `OPENAI_API_KEY`, the `AI_*` settings and `AI_PRICES_JSON` from the repo's `.env`. Each run writes `reports/<date>-<model>.md` and a `.json` with the raw numbers. Reports hold fixture ids, labels and numbers only, never email text.

## Fixtures

`fixtures/` has 50 threads, at least 6 of each type:
- 46 converted from the Phase 1 sample inboxes, with "now" fixed at 2027-01-13 18:00 UTC;
- 4 written for this eval (2 spam, 2 promotions) to reach 6 of each.

All people, companies and addresses are fictional. No real email is ever committed.

Each fixture's `expected` block holds:
- `type`;
- `response_expectation`;
- the `status` `detectStatus` gives for it (a test keeps the two consistent);
- `priority`, or null for bulk mail;
- the action items a good answer covers, matched by meaning words;
- `meeting`: checked only where the email states an exact time. Times are UTC unless the email names a zone. `end` and `change` are null when the email doesn't say.

List headers and calendar parts are off in every fixture. In the app, signals sort most newsletters, promotions and invitations before the model sees them, so the eval tests the model on the text alone.
