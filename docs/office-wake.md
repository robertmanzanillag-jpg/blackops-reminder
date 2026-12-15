# Office wake (run the office and nudge the factory without GitHub Actions)

`POST /api/integrations/office/wake` lets one trusted, always-on caller (KONG's 24/7 server) start the
bounded office cycle inside this web app and nudge the Software Factory operator. It replaces the
external cron that dispatched `.github/workflows/office-worker-cloud.yml` every 15 minutes.

It is **off by default**. Nothing changes until `OFFICE_WAKE_ENABLED=true` and a 32+ character
`OFFICE_WAKE_SECRET` are set in the published app.

## Why a wake and not a timer

This app is published as Autoscale: it only runs, and is only billed, while a request is being served.
A background timer here stops whenever the instance goes idle. So the caller starts a cycle with one
signed POST and then calls `status` with `"wait": true` while the cycle is `running`. Each of those
calls is held open for up to 15 seconds (under the start proxy's 30-second timeout) and returns early
when the cycle ends, so a request is in flight for practically the whole cycle. That keeps the
instance alive, with CPU, for exactly as long as there is work; when the office goes idle the caller
stops and the instance can sleep again.

## Request

```
POST /api/integrations/office/wake
content-type: application/json
x-office-wake-timestamp: <milliseconds since epoch, 13 digits>
x-office-wake-signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>" with OFFICE_WAKE_SECRET>

{"action":"wake","target":"auto"}      target: auto | office | factory | both
{"action":"status","wait":true}        wait is optional; without it the answer is immediate
```

Response: `{"state":"started|running|idle|cooldown","runId","startedAt","last":{"ok","reason","cycles","endedAt"},"factory":{"poked","operator"}}`.
`503 OFFICE_WAKE_DISABLED` when off, `401 OFFICE_WAKE_UNAUTHORIZED` for any signature, clock (±5 min)
or body problem. No query string, no other verb, no session.

- `auto` (the 15-minute tick): one office cycle unless one ended less than 5 minutes ago; nudges the
  factory at most every 2 hours (the workflow's cadence).
- `both` (the owner just wrote to the CEO): office cycle now and factory nudge now.
- One cycle at a time: a wake during a running cycle joins it.
- The factory nudge only ends the operator's idle wait, exactly like a newly saved order. A blocked
  operator stays blocked and its code is returned in `factory.operator`.

## What runs

`dist/office-worker-once.cjs` (the reviewed `script/office-worker-once.ts`, bundled by
`script/build.ts`) as a child process with the same variables the workflow gave it and nothing else
from the web process. Before it, `dist/shared-credit-config-from-db.cjs` derives the shared-credit file
read-only from the ledger; `OPENAI_SHARED_CREDIT_CONFIG_JSON` is only the fallback. Budget: the
executor's own 13 minutes, SIGTERM at 15, hard stop 3 minutes later. The exclusive PostgreSQL
ownership lock, the review-only flags and every budget are the executor's own and are unchanged.

Not moved by this change (they still live only in the workflows): the daily dropshipping hot-products
step, the credit-pacer GitHub issue, Clippers and Black Room clips.

## Variables for the published app (Replit → Publishing → secrets)

Same names as the GitHub secrets/variables, so they are copied, not renamed.

| Name | Kind | Value |
| --- | --- | --- |
| `OFFICE_WAKE_ENABLED` | variable | `true` |
| `OFFICE_WAKE_SECRET` | secret | new random value, 32+ characters; the same value goes into KONG |
| `OFFICE_WORKER_CLOUD_ENABLED` | variable | `true` (the existing pause switch; anything else pauses the office) |
| `OFFICE_DATABASE_URL` | secret | the **direct** (session, not pooled) PostgreSQL URL |
| `OFFICE_OWNER_ID` | secret | owner id |
| `OFFICE_OPENAI_API_KEY` | secret | office OpenAI key |
| `OFFICE_GITHUB_TOKEN` | secret | read token used by the code/github roles |
| `ANTHROPIC_API_KEY` | secret | Claude key (fallback when OpenAI is out of credit) |
| `KONG_OFFICE_READ_TOKEN`, `STRIPE_READONLY_KEY` | secret | as in GitHub |
| `OPENAI_SHARED_CREDIT_CONFIG_JSON` | secret | optional fallback only |

Non-secret values, copied from the last healthy cloud run (2026-12-11). They are already in `.replit`
under `[userenv.production]`, so only the switch and the secrets above have to be added by hand:

```
OFFICE_OPENAI_MODEL=gpt-6.1-sol
OFFICE_OPENAI_MONTHLY_TOKEN_LIMIT=4500000
OFFICE_ANTHROPIC_FALLBACK_ENABLED=true
OFFICE_ANTHROPIC_MONTHLY_BUDGET_USD=20
OFFICE_ACADEMY_PREPARATION_ENABLED=true
OFFICE_ACADEMY_EXECUTION_ENABLED=true
OFFICE_REVIEW_BENCHMARK_PROMOTION_ENABLED=true
OFFICE_INTERNAL_WORK_ENABLED=true
OFFICE_ROLE_WORK_ENABLED=true
OFFICE_WEB_SOURCES_ENABLED=true
OFFICE_WEB_SOURCE_ORIGIN=https://robplanner.replit.app
OFFICE_ROLE_ACADEMY_ENABLED=true
OFFICE_ROLE_ACADEMY_DAILY_PAIRS=7
OFFICE_CAPABILITY_TRAINING_ENABLED=true
OFFICE_CAPABILITY_MAX_CALLS_PER_DAY=56
OFFICE_SHARED_CREDITS_REQUIRED=true
OFFICE_SELF_HEAL_ENABLED=true
OFFICE_CREDIT_OVERSPEND_ALERT_DAYS=3
FACTORY_API_PRICING_CONFIG=<same JSON as the GitHub variable>
```

`OFFICE_EXPECTED_WEB_REVISION` is optional here: it defaults to this deployment's `OFFICE_WEB_REVISION`.
Shared-credit pricing defaults match the workflow (`openai-2026-11-19`, `gpt-6.1-sol`, 2 / 10 USD per
million, valid until `2026-12-31T00:00:00Z`). **That date is a hard stop**: set
`OFFICE_SHARED_CREDIT_PRICING_VALID_UNTIL` to a reviewed later date before it passes, or the office
stops with `PRICING_EXPIRED` whether it runs here or on GitHub.

## Verify after publishing

1. With the wake off: a signed `status` returns `503 OFFICE_WAKE_DISABLED`.
2. Turn it on, send a signed `{"action":"wake","target":"office"}`: `state` is `started`, then `running`.
3. Call `status` (with `"wait": true`) until `idle`. `last.reason` is `idle` or `deadline` with `ok: true`. A value such as
   `OFFICE_WAKE_MISSING_OFFICE_DATABASE_URL`, `OFFICE_WAKE_ENTRY_MISSING` (build did not produce the
   bundle) or `CODE_28P01` (wrong database password) names what to fix.
4. Agents Office shows a council round newer than the wake.

## Roll back

Set `OFFICE_WAKE_ENABLED` to anything but `true` (immediate, no publish needed beyond the variable).
The route then answers 503 and no cycle can start. The GitHub workflow is untouched and can run again
at any time; the office's own ownership lock already prevents two executors at once.

## Known limits

- The office executor needs memory beside the web server. If `last.reason` is
  `OFFICE_WAKE_CHILD_FAILED` with no code, check the deployment log for an out-of-memory stop and
  raise the machine size.
- State (`last`, cooldowns) is per instance and resets on a cold start. Duplicate work is still
  impossible: the executor's database lock is the real guard.
- A captured request can be replayed for five minutes. It can only ask for the same bounded,
  single-flight cycle.
