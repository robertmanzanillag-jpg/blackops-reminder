# Shared OpenAI credit grant (Office + factory)

## Monthly OpenAI grant (standing approval)

`script/openai-monthly-grant.ts` creates the ledger of the current UTC month: scope `openai-YYYY-MM`,
valid until the first instant of the next month, evidence `owner-approved-2026-12-29`. The repository
variable `OPENAI_MONTHLY_BUDGET_USD` is the approval switch: `150` renews each month; missing, invalid or
above 150 means no grant. Deleting it stops the next renewal but does not cancel the current month.
It runs from `factory-ops` `credit-new` (confirm=APLICAR) and before each office and factory run.

- OpenAI spending already recorded this calendar month on any other shared ledger (open holds in full)
  is deducted, so December 2026 cannot exceed 150 with the old and new scopes together.
- Another grant that is still valid refuses the creation (`CREDIT_GRANT_OVERLAP`).
- A repeat or a concurrent run is a no-op. A grant is never edited, refilled or, if its row is lost,
  recreated (`CREDIT_MONTHLY_LEDGER_MISSING`).
- Every grant is recorded in the append-only council row `shared-openai-credit-monthly-grants-v1`.

## Ledger

One durable ledger funds both consumers (`office`, `factory`). It holds a single
verified grant with an expiry: there is no monthly reset, refill or top-up. A new
billing period (for example the ChatGPT Pro API credit renewal) gets a **new
scope**, never an edited grant.

`script/shared-credit-grant.ts` is the operator tool. It never loads `.env` files,
never prints connection strings or keys, and fails with static codes only.

```bash
# Read-only balance of an existing ledger
node --import tsx script/shared-credit-grant.ts status --scope=<scope>

# Read-only: print the worker config for the EXISTING grant
node --import tsx script/shared-credit-grant.ts config --scope=<scope> \
  --model=gpt-6.1-sol --input-usd-per-million=2 --output-usd-per-million=10 \
  --pricing-valid-until=<ISO>

# New billing period: dry run first, then --apply (refuses if the scope exists)
node --import tsx script/shared-credit-grant.ts new --scope=<scope> --id=<grant-id> \
  --usd=<verified balance> --expires=<cycle end ISO> --evidence=<billing-ui-note> \
  --model=gpt-6.1-sol --input-usd-per-million=2 --output-usd-per-million=10 \
  --pricing-valid-until=<ISO> [--apply]
```

Run it with `DATABASE_URL` set to the production database (for example
`DATABASE_URL="$PROD_DB_URL" node --import tsx ...`). The line starting with
`CONFIG_JSON=` is the value for the GitHub secret `OPENAI_SHARED_CREDIT_CONFIG_JSON`
used by both `office-worker-cloud.yml` and `software-factory-cloud.yml` as a fallback: the workflows first
derive that JSON read-only with `script/shared-credit-config-from-db.ts` from the ledger of the variable
`OFFICE_SHARED_CREDIT_SCOPE` when it is set, otherwise from the current UTC month's ledger (`openai-YYYY-MM`).
It contains
no credentials, but treat it as private configuration.

`--usd` must be the balance verified in the OpenAI billing page **after** all
earlier charges; the tool does not read provider billing. Pricing must be the
current per-token price of the configured model: the worker refuses calls when the
model differs or the pricing has expired. A ledger with an `unknown` reservation
blocks all new admissions (Office **and** factory) until it is reconciled; `status` reports `uncertain`.

Reconcile with the `factory-ops` action `credit-reconcile`: without `confirm` it is a dry run that
lists each `unknown` row (consumer, kind, amount, createdAt). With `confirm=APLICAR` it settles each
one at its **full reserved amount** (conservative: assumed spent, never refunded), records one
audit event (`shared-openai-credit-reconcile-audit-v1`) and touches no other row. CLI equivalent:
`node --import tsx script/shared-credit-grant.ts reconcile --scope=<scope> --reason=<id> [--apply]`.

Factory admission holds never call a provider, so a failed admission now settles (job queued) or
releases (job absent) its hold instead of marking it `unknown`; model calls that fail before their
execution window opens are released too. Only a possibly dispatched provider call becomes `unknown`.
