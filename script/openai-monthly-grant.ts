// Creates the shared OpenAI credit ledger of the CURRENT UTC calendar month under the owner's standing
// approval (docs/shared-credit-grant.md). Used by factory-ops `credit-new` and, before each office and
// factory run, by office-worker-cloud.yml so every month renews by itself.
//
//   node --import tsx script/openai-monthly-grant.ts [--apply]      (dry run without --apply)
//
// OPENAI_MONTHLY_BUDGET_USD is the auditable switch: missing, invalid or above the approved ceiling =
// no grant. One grant per month: scope openai-YYYY-MM, valid until the first instant of the next month,
// never edited, refilled or recreated. OpenAI spending already recorded this month on any other shared
// ledger is deducted, and a still-valid other grant refuses the creation. Prints static JSON/codes only.
import { councilOwnerKey, createCouncilPool, createCouncilStore, type CouncilPool } from "../server/agent-council-store";
import { createSharedOpenAiCreditLedger, type SharedCreditState, type VerifiedCreditGrant } from "../server/shared-openai-credit-ledger";
import { OPENAI_MONTHLY_CAP_USD } from "../shared/api-monthly-budget";
import { ledgerOwner, monthlyCreditScope } from "./shared-credit-grant";

export const OPENAI_MONTHLY_EVIDENCE = "owner-approved-2026-12-29";
/** Append-only: one entry per month with the exact grant, written before the ledger. */
export const MONTHLY_GRANT_AUDIT_OWNER = JSON.stringify(["shared-openai-credit-monthly-grants-v1"]);
type AuditEntry = { scope: string; status: "prepared" | "created"; budgetMicroUsd: number; alreadySpentMicroUsd: number; grant: VerifiedCreditGrant; createdAt?: string };

/** Approved budget in microUSD; throws a static code when there is no valid standing approval. */
export function monthlyBudgetMicroUsd(raw: string | undefined): number {
  const text = raw?.trim() ?? "";
  if (!text) throw Error("OPENAI_MONTHLY_BUDGET_NOT_APPROVED");
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(text) || Number(text) <= 0) throw Error("OPENAI_MONTHLY_BUDGET_INVALID");
  if (Number(text) > OPENAI_MONTHLY_CAP_USD) throw Error("OPENAI_MONTHLY_BUDGET_OVER_LIMIT");
  return Math.round(Number(text) * 1_000_000);
}

/** OpenAI spending of this calendar month already recorded on the other shared ledgers. Open holds
 * count in full; a row counts if it was created or settled this month. */
export function monthSpentElsewhere(states: readonly SharedCreditState[], monthStart: string): number {
  const start = Date.parse(monthStart);
  let total = 0;
  for (const state of states) for (const row of state.reservations) {
    if (Date.parse(row.createdAt) < start && !(row.settledAt && Date.parse(row.settledAt) >= start)) continue;
    total += row.status === "settled" ? row.actualMicroUsd! : row.reservedMicroUsd;
  }
  if (!Number.isSafeInteger(total)) throw Error("CREDIT_TOTAL_OVERFLOW");
  return total;
}

/** Shared-credit ledgers other than `scope`. A row counts only if its key is the hash of its own scope. */
async function otherLedgers(pool: CouncilPool, scope: string): Promise<SharedCreditState[]> {
  const client = await pool.connect();
  try {
    const result = await client.query("SELECT owner_key, state FROM agent_council_state WHERE jsonb_typeof(state->'grant') = 'object' AND state->'grant'->>'accountScope' IS NOT NULL");
    return result.rows.map(row => ({ key: String(row.owner_key), state: row.state as SharedCreditState }))
      .filter(({ key, state }) => state.grant!.accountScope !== scope && key === councilOwnerKey(ledgerOwner(state.grant!.accountScope))).map(({ state }) => state);
  } finally { client.release(); }
}

export async function ensureMonthlyGrant(pool: CouncilPool, input: { budget: string | undefined; apply: boolean; now: () => Date }) {
  const budgetMicroUsd = monthlyBudgetMicroUsd(input.budget), at = input.now(), scope = monthlyCreditScope(at);
  const store = createCouncilStore(pool), monthStart = `${scope.slice(7)}-01T00:00:00.000Z`;
  const expiresAt = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)).toISOString();
  const view = (entry: AuditEntry) => ({ scope, grantUsd: entry.grant.availableMicroUsd / 1e6, alreadySpentUsd: entry.alreadySpentMicroUsd / 1e6, expiresAt: entry.grant.expiresAt });
  const exists = async () => {
    const raw = await store.read(ledgerOwner(scope));
    if (raw === null) return false;
    // A provisioned but empty or foreign row is not this month's grant: stop for review.
    const grant = (JSON.parse(raw) as SharedCreditState).grant;
    if (grant?.accountScope !== scope || grant.expiresAt !== expiresAt) throw Error("CREDIT_MONTHLY_LEDGER_UNEXPECTED");
    return true;
  };
  const parseAudit = (raw: string | null): AuditEntry[] => {
    const entries = raw === null ? [] : JSON.parse(raw) as AuditEntry[];
    if (!Array.isArray(entries)) throw Error("AUDIT_CORRUPT");
    return entries;
  };
  const markCreated = () => store.transact(MONTHLY_GRANT_AUDIT_OWNER, async raw => JSON.stringify(parseAudit(raw).map(entry =>
    entry.scope === scope && entry.status === "prepared" ? { ...entry, status: "created", createdAt: input.now().toISOString() } : entry)));

  const recorded = parseAudit(await store.read(MONTHLY_GRANT_AUDIT_OWNER)).find(entry => entry.scope === scope);
  if (await exists()) {
    if (input.apply && recorded?.status === "prepared") await markCreated();
    return { result: "exists" as const, scope };
  }
  const others = await otherLedgers(pool, scope);
  if (others.some(state => !(Date.parse(state.grant!.expiresAt) <= at.getTime()))) throw Error("CREDIT_GRANT_OVERLAP");
  const alreadySpentMicroUsd = monthSpentElsewhere(others, monthStart), availableMicroUsd = budgetMicroUsd - alreadySpentMicroUsd;
  if (availableMicroUsd <= 0) throw Error("OPENAI_MONTHLY_BUDGET_ALREADY_SPENT");
  const planned: AuditEntry = { scope, status: "prepared", budgetMicroUsd, alreadySpentMicroUsd, grant: { id: `grant-${scope}`, accountScope: scope,
    availableMicroUsd, observedAt: at.toISOString(), expiresAt, verificationEvidenceId: OPENAI_MONTHLY_EVIDENCE } };
  if (!input.apply) return { result: "dry-run" as const, ...view(planned) };

  // 1) Record the exact grant. Concurrent runs all adopt the first recorded one.
  let entry = planned;
  await store.transact(MONTHLY_GRANT_AUDIT_OWNER, async raw => {
    const entries = parseAudit(raw), prior = entries.find(item => item.scope === scope);
    entry = prior ?? planned;
    return JSON.stringify(prior ? entries : [...entries, planned]);
  });
  // 2) Create the ledger from that record, in one row-locked step; an existing ledger is never touched.
  let created = false;
  await store.transact(ledgerOwner(scope), async raw => {
    if (raw !== null) { created = false; return raw; }
    // Created before and now missing: storage was lost. Never hand out the month's money again.
    if (entry.status === "created") throw Error("CREDIT_MONTHLY_LEDGER_MISSING");
    if (monthlyCreditScope(input.now()) !== scope) throw Error("CREDIT_MONTH_CHANGED");
    created = true;
    return JSON.stringify({ version: 1, grant: entry.grant, reservations: [], lastObservedAt: input.now().toISOString() } satisfies SharedCreditState);
  });
  await exists();
  await markCreated();
  // The ledger's own validation of what was stored (plain snapshot, no write).
  const stored = JSON.parse((await store.read(ledgerOwner(scope)))!) as SharedCreditState;
  await createSharedOpenAiCreditLedger({ grant: stored.grant!, now: input.now, maximumGrantObservationAgeMs: 60_000,
    transact: async change => structuredClone(change(structuredClone(stored))) }).status();
  return { result: created ? "created" as const : "exists" as const, ...view(entry) };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== "--apply")) throw Error("ARGUMENT_INVALID");
  if (!process.env.DATABASE_URL?.trim()) throw Error("DATABASE_URL_REQUIRED");
  monthlyBudgetMicroUsd(process.env.OPENAI_MONTHLY_BUDGET_USD); // refuse before connecting
  const outcome = await ensureMonthlyGrant(await createCouncilPool("openai-monthly-grant"), { budget: process.env.OPENAI_MONTHLY_BUDGET_USD, apply: argv.length === 1, now: () => new Date() });
  console.log(JSON.stringify({ openaiMonthlyGrant: outcome }));
}

if (process.argv[1]?.endsWith("openai-monthly-grant.ts")) {
  void main().catch(error => {
    // Static codes only: never print driver errors, which can include connection details.
    const message = error instanceof Error && /^[A-Z][A-Z_]{2,80}$/.test(error.message) ? error.message : "OPENAI_MONTHLY_GRANT_FAILED";
    console.error(`openai monthly grant: none (${message})`);
    process.exitCode = 1;
  }).finally(() => setTimeout(() => process.exit(process.exitCode ?? 0), 100).unref());
}
