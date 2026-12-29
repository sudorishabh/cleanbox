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

# Summary eval

Compares thread summaries from the current summary model (`AI_MODEL_FAST`, gpt-6-luna) and gpt-6.1-sol (design §10). It makes 60 billed calls for the full set, so it also never runs in CI.

```sh
pnpm --filter @clearbox/ai eval:summary                       # 30 threads x 2 models
pnpm --filter @clearbox/ai eval:summary --limit 3             # a cheap smoke test (6 calls)
pnpm --filter @clearbox/ai eval:summary --sol-effort medium   # try another effort for sol
```

Each run writes four files to `reports/`:
- `<date>-summaries.md`: key-fact coverage, the 70-word limit, names, dates or numbers not in the thread, latency, tokens and cost per summary, and a recommendation;
- `<date>-summaries-side-by-side.md`: each thread's key facts and its two summaries as A and B, in an order that doesn't reveal the model;
- `<date>-summaries-key.json`: which model is A and which is B;
- `<date>-summaries.json`: the numbers.

Mark the better summary of each pair with an `x` in the side-by-side sheet, then count your picks:

```sh
pnpm --filter @clearbox/ai eval:summary --tally packages/ai/eval/reports/<date>-summaries-side-by-side.md
```

## Summary fixtures

`summary-fixtures/` has 30 fictional threads of 3 to 7 messages: contract and invoice disputes, delays, hiring, incidents, scheduling across time zones. 15 contain a change of plan, where only the final date or amount counts. Each lists 3 to 5 key facts with the spellings that count as stating them.

The "not in the thread" check flags capitalized words, dates and numbers that appear nowhere in the thread. It skips the first word of a sentence unless that's a date, and it can still flag a harmless word, so the report lists what it found for you to confirm.
