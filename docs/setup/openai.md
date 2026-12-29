# Set up OpenAI for AI sorting

Clearbox sorts mail by rules and signals on its own. With an OpenAI key, it also classifies the conversations those can't sort: their type, who should reply, priority, action items and meeting times. OpenAI charges for each call, so the steps below put a hard spending cap in place first.

## 1. Create an organization and a project

1. Sign in at https://platform.openai.com.
2. Create a project for Clearbox, for example `clearbox-dev`, under **Settings → Projects**.

## 2. Keep your data out of training

Under **Settings → Organization → Data controls**, make sure sharing inputs and outputs with OpenAI is **off**. This is off by default for API organizations; check it anyway. Clearbox never turns it on.

Clearbox sends every request with `store: false` and uses no stored OpenAI features (no Files, Batch, vector stores, Conversations or Assistants). Until zero data retention (ZDR) is approved for your organization, OpenAI keeps API data for up to 30 days for abuse monitoring. The privacy policy says so.

## 3. Cap the spending

1. Under **Settings → Billing**, add a small prepaid amount; a few dollars covers development and several eval runs.
2. Turn auto-recharge **off**, so the balance is the most you can spend.
3. In the project's **Limits**, set a monthly budget and an alert below it.

`AI_DAILY_TOKEN_LIMIT_PER_USER` in `.env` adds a daily cap per Clearbox user. Once a user reaches it, their mail is sorted by rules and signals only, with "Unsure" on the rest, until the next UTC day.

## 4. Create a project key

In the Clearbox project, open **API keys → Create new secret key**. Make it owned by the project, and give it the least access the dashboard allows: Clearbox only calls the Responses API (`POST /v1/responses`).

Put it in `.env` (never in the repo):

```
OPENAI_API_KEY=sk-proj-...
OPENAI_PROJECT_ID=proj_...
```

## 5. Add the prices

The eval reports a real cost per email only if it knows the prices. Copy the current per-million-token prices for each model from OpenAI's pricing page:

```
AI_PRICES_JSON={"gpt-6-luna":{"input":0,"cached_input":0,"output":0},"gpt-6.1-sol":{"input":0,"cached_input":0,"output":0}}
```

Replace the zeros with the real numbers. Output prices cover reasoning tokens too.

## 6. Run the eval

```sh
pnpm --filter @clearbox/ai eval --limit 5   # smoke test: 10 calls
pnpm --filter @clearbox/ai eval             # full run: 50 threads x 2 prompts = 100 calls
```

The report lands in `packages/ai/eval/reports/`, with accuracy per type, status accuracy, latency and cost per email. It ends with a recommendation for the prompt and for `AI_UNSURE_THRESHOLD`. Nothing changes until you decide.

Then the summary eval, which decides whether summaries stay on gpt-6-luna:

```sh
pnpm --filter @clearbox/ai eval:summary --limit 3   # smoke test: 6 calls
pnpm --filter @clearbox/ai eval:summary             # full run: 30 threads x 2 models = 60 calls
```

It writes a report and a side-by-side sheet showing each thread's two summaries as A and B. Mark the better one in each pair, then run the `--tally` command the sheet gives to count your picks.

## 7. Turn it on

Restart `pnpm dev`. The worker logs `ai: { model: "gpt-6-luna", effort: "low" }` when it starts; without a key it logs that mail is sorted by rules and signals only.

New mail that signals can't sort is classified within seconds. A freshly connected mailbox's backlog is classified newest first, behind new mail, and Settings → Accounts shows "Sorting with AI: 120 of 1,840" until it's done. `AI_CLASSIFY_MAX_PER_MINUTE` (default 60) and `AI_CLASSIFY_MAX_PER_MINUTE_PER_USER` (default 20) pace it. If OpenAI answers 429, the queue pauses for the time it asks.

The web app shows the AI features once the API has the key: the summary and suggested replies when you open a thread, "Draft full reply", "AI assist" in the composer, chips for plain-language search in the command palette (Ctrl K), and the briefing on the dashboard, written on your first visit each day.

To stop AI, remove `OPENAI_API_KEY` and restart both. The AI features disappear from the app. Sorting already stored stays until the next message in each conversation.
