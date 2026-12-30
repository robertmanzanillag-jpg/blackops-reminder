import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { councilOwnerKey, createCouncilStore, type CouncilPool } from "../server/agent-council-store";
import { createSharedOpenAiCreditLedger, type SharedCreditState } from "../server/shared-openai-credit-ledger";
import { createSharedCreditTransaction } from "../server/shared-openai-credit-store";
import { ensureMonthlyGrant, MONTHLY_GRANT_AUDIT_OWNER, monthlyBudgetMicroUsd } from "../script/openai-monthly-grant";
import { ledgerOwner } from "../script/shared-credit-grant";
import { deriveConfig } from "../script/shared-credit-config-from-db";

const sha = "a".repeat(64);
/** In-memory agent_council_state with the real per-owner advisory lock semantics. */
function memory() {
  const rows = new Map<string, any>(), locks = new Map<string, Promise<void>>();
  const failOn: { insert?: string } = {};
  const pool: CouncilPool = { async connect() {
    let release: (() => void) | undefined, pending: [string, any] | undefined;
    const end = () => { release?.(); release = undefined; pending = undefined; };
    return { async query(sql: string, values: unknown[] = []) {
      const key = String(values[0]);
      if (sql.includes("pg_advisory_xact_lock")) { while (locks.has(key)) await locks.get(key); let done!: () => void; locks.set(key, new Promise<void>(r => { done = r; })); release = () => { locks.delete(key); done(); }; return { rows: [] }; }
      if (sql.startsWith("INSERT")) { if (failOn.insert === key) { failOn.insert = undefined; throw Error("connection lost"); } pending = [key, JSON.parse(String(values[1]))]; return { rows: [] }; }
      if (sql === "COMMIT") { if (pending) rows.set(...pending); end(); return { rows: [] }; }
      if (sql === "ROLLBACK") { end(); return { rows: [] }; }
      if (!sql.startsWith("SELECT")) return { rows: [] };
      if (values.length) return { rows: rows.has(key) ? [{ owner_key: key, state: structuredClone(rows.get(key)), grant: structuredClone(rows.get(key).grant) }] : [] };
      return { rows: [...rows].filter(([, s]) => s?.grant?.accountScope).map(([owner_key, s]) => ({ owner_key, state: structuredClone(s), grant: structuredClone(s.grant) })) };
    }, release() {} };
  } };
  const at = (owner: string) => rows.get(councilOwnerKey(owner));
  return { pool, rows, failOn, state: (scope: string) => at(ledgerOwner(scope)) as SharedCreditState, audit: () => at(MONTHLY_GRANT_AUDIT_OWNER) as any[],
    put: (scope: string, state: unknown) => rows.set(councilOwnerKey(ledgerOwner(scope)), state) };
}
const row = (key: string, createdAt: string, extra: Record<string, unknown>) => ({ key, consumer: "office", requestSha256: sha, reservedMicroUsd: 5_000_000, createdAt, ...extra });
const settled = (key: string, createdAt: string, actualMicroUsd: number, settledAt = createdAt) => row(key, createdAt, { status: "settled", actualMicroUsd, settlementEvidenceId: `r-${key}`, settledAt, reconciled: false });
const old = (expiresAt = "2026-12-19T23:59:59.000Z") => ({ version: 1, lastObservedAt: "2026-12-19T00:00:00.000Z",
  grant: { id: "g", accountScope: "openai-2026-11-19", availableMicroUsd: 200_000_000, observedAt: "2026-11-19T00:00:00.000Z", expiresAt, verificationEvidenceId: "e" },
  reservations: [settled("nov", "2026-11-25T00:00:00.000Z", 40_000_000), settled("straddle", "2026-11-30T23:59:59.000Z", 1_000_000, "2026-12-01T00:00:01.000Z"),
    settled("dec", "2026-12-05T00:00:00.000Z", 12_500_000), row("open", "2026-12-18T00:00:00.000Z", { status: "unknown", unknownEvidenceId: "u" })] });
const run = (m: ReturnType<typeof memory>, iso: string, budget: string | undefined = "150", apply = true) => ensureMonthlyGrant(m.pool, { budget, apply, now: () => new Date(iso) });

test("standing approval: missing, invalid or over-limit values never grant", async () => {
  for (const value of [undefined, "", "  "]) assert.throws(() => monthlyBudgetMicroUsd(value), /^Error: OPENAI_MONTHLY_BUDGET_NOT_APPROVED$/);
  for (const value of ["0", "-1", "abc", "1e2", "150,00", "Infinity", "0x96", "15.123"]) assert.throws(() => monthlyBudgetMicroUsd(value), /^Error: OPENAI_MONTHLY_BUDGET_INVALID$/, value);
  for (const value of ["150.01", "151", "200", "250", "300"]) assert.throws(() => monthlyBudgetMicroUsd(value), /^Error: OPENAI_MONTHLY_BUDGET_OVER_LIMIT$/, value);
  assert.equal(monthlyBudgetMicroUsd("150"), 150_000_000); assert.equal(monthlyBudgetMicroUsd(" 99.50 "), 99_500_000);
  const m = memory();
  for (const value of ["", "200"]) await assert.rejects(run(m, "2027-01-01T00:00:00.000Z", value));
  assert.equal(m.rows.size, 0);
  const { OPENAI_MONTHLY_BUDGET_USD: _, ...env } = process.env;
  const cli = spawnSync(process.execPath, ["--import", "tsx", "script/openai-monthly-grant.ts", "--apply"], { env: { ...env, DATABASE_URL: "postgres://u:secretpw@127.0.0.1:1/x" }, encoding: "utf8", timeout: 60_000 });
  assert.equal(cli.status, 1); assert.equal((cli.stdout + cli.stderr).trim(), "openai monthly grant: none (OPENAI_MONTHLY_BUDGET_NOT_APPROVED)");
});

test("January: exact scope, amount, UTC window, evidence and audit; workers find it with no variable", async () => {
  const m = memory();
  assert.equal((await run(m, "2027-01-01T00:00:00.000Z", "150", false)).result, "dry-run"); assert.equal(m.rows.size, 0);
  const out = await run(m, "2027-01-01T00:00:00.000Z");
  assert.deepEqual(out, { result: "created", scope: "openai-2027-01", grantUsd: 150, alreadySpentUsd: 0, expiresAt: "2027-02-01T00:00:00.000Z" });
  assert.deepEqual(m.state("openai-2027-01").grant, { id: "grant-openai-2027-01", accountScope: "openai-2027-01", availableMicroUsd: 150_000_000,
    observedAt: "2027-01-01T00:00:00.000Z", expiresAt: "2027-02-01T00:00:00.000Z", verificationEvidenceId: "owner-approved-2026-12-29" });
  assert.equal(m.audit().length, 1); assert.equal(m.audit()[0].status, "created"); assert.equal(m.audit()[0].budgetMicroUsd, 150_000_000);
  const env = { OFFICE_SHARED_CREDIT_PRICING_MODEL: "gpt-6.1-sol", OFFICE_SHARED_CREDIT_INPUT_USD_PER_MILLION: "2", OFFICE_SHARED_CREDIT_OUTPUT_USD_PER_MILLION: "10", OFFICE_SHARED_CREDIT_PRICING_VALID_UNTIL: "2027-03-31T00:00:00Z", OFFICE_SHARED_CREDIT_SCOPE: "" };
  assert.equal((await deriveConfig(m.pool, env, new Date("2027-01-15T00:00:00Z"))).config.grant.accountScope, "openai-2027-01");
  await assert.rejects(deriveConfig(m.pool, env, new Date("2027-02-01T00:00:00Z")), /GRANT_EXPIRED/);
});

test("December: spending already recorded this calendar month is deducted, November's is not", async () => {
  const m = memory(); m.put("openai-2026-11-19", old());
  const out = await run(m, "2026-12-30T12:00:00.000Z");
  assert.equal((out as any).alreadySpentUsd, 18.5); // 1 (settled in December) + 12.5 + 5 (open hold in full)
  assert.equal(m.state("openai-2026-12").grant!.availableMicroUsd, 131_500_000);
  // January starts whole: December's rows do not reduce it.
  assert.equal((await run(m, "2027-01-01T00:00:00.000Z") as any).grantUsd, 150);
  const spent = memory(), state = old(); state.reservations.push(settled("big", "2026-12-06T00:00:00.000Z", 140_000_000)); spent.put("openai-2026-11-19", state);
  await assert.rejects(run(spent, "2026-12-30T12:00:00.000Z"), /OPENAI_MONTHLY_BUDGET_ALREADY_SPENT/); assert.equal(spent.state("openai-2026-12"), undefined);
});

test("a still valid other grant refuses the overlap", async () => {
  const m = memory(); m.put("openai-2026-11-19", old("2027-01-05T00:00:00.000Z"));
  await assert.rejects(run(m, "2027-01-01T00:00:00.000Z"), /CREDIT_GRANT_OVERLAP/); assert.equal(m.rows.size, 1);
});

test("idempotent and concurrent: one ledger, never refilled, not even by a changed budget", async () => {
  const m = memory(), at = "2027-01-01T00:00:00.000Z";
  const all = await Promise.all(Array.from({ length: 8 }, (_, i) => run(m, new Date(Date.parse(at) + i).toISOString())));
  assert.equal(all.filter(r => r.result === "created").length, 1); assert.equal(m.audit().length, 1);
  const grant = m.state("openai-2027-01").grant!;
  const ledger = createSharedOpenAiCreditLedger({ grant, now: () => new Date("2027-01-10T00:00:00Z"), maximumGrantObservationAgeMs: 60_000, transact: createSharedCreditTransaction(createCouncilStore(m.pool), "openai-2027-01") });
  await ledger.reserve({ key: "a", consumer: "office", requestSha256: sha, maximumMicroUsd: 150_000_000 });
  await assert.rejects(ledger.reserve({ key: "b", consumer: "factory", requestSha256: sha, maximumMicroUsd: 1 }), /CREDIT_UNAVAILABLE/);
  const before = structuredClone(m.state("openai-2027-01"));
  for (const budget of ["150", "10"]) assert.deepEqual(await run(m, "2027-01-20T00:00:00.000Z", budget), { result: "exists", scope: "openai-2027-01" });
  assert.deepEqual(m.state("openai-2027-01"), before); assert.equal(m.audit().length, 1);
});

test("month boundary: the last instant belongs to the old month and its grant cannot dispatch after it", async () => {
  const m = memory();
  assert.equal((await run(m, "2026-12-31T23:59:59.999Z")).scope, "openai-2026-12");
  assert.equal((await run(m, "2027-01-01T00:00:00.000Z")).scope, "openai-2027-01");
  let clock = "2026-12-31T23:59:59.999Z";
  const ledger = createSharedOpenAiCreditLedger({ grant: m.state("openai-2026-12").grant!, now: () => new Date(clock), maximumGrantObservationAgeMs: 60_000, transact: createSharedCreditTransaction(createCouncilStore(m.pool), "openai-2026-12") });
  await ledger.reserve({ key: "last", consumer: "office", requestSha256: sha, maximumMicroUsd: 1 });
  clock = "2027-01-01T00:00:00.000Z";
  await assert.rejects(ledger.executionWindow("last"), /CREDIT_EXPIRED/); await assert.rejects(ledger.reserve({ key: "late", consumer: "office", requestSha256: sha, maximumMicroUsd: 1 }), /CREDIT_EXPIRED/);
});

test("a crash before the ledger resumes with the same grant; a lost ledger is never recreated", async () => {
  const m = memory(), key = councilOwnerKey(ledgerOwner("openai-2027-01"));
  m.failOn.insert = key;
  await assert.rejects(run(m, "2027-01-01T00:00:00.000Z"), /connection lost/);
  assert.equal(m.audit()[0].status, "prepared"); assert.equal(m.state("openai-2027-01"), undefined);
  assert.equal((await run(m, "2027-01-01T01:00:00.000Z")).result, "created");
  assert.equal(m.state("openai-2027-01").grant!.observedAt, "2027-01-01T00:00:00.000Z");
  m.rows.delete(key);
  await assert.rejects(run(m, "2027-01-02T00:00:00.000Z"), /CREDIT_MONTHLY_LEDGER_MISSING/); assert.equal(m.state("openai-2027-01"), undefined);
  m.put("openai-2027-01", { version: 1, grant: null, reservations: [], lastObservedAt: null });
  await assert.rejects(run(m, "2027-01-02T00:00:00.000Z"), /CREDIT_MONTHLY_LEDGER_UNEXPECTED/);
});
