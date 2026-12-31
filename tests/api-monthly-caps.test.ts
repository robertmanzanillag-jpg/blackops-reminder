import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { API_MONTHLY_LIMIT_CENTS, API_MONTHLY_LIMIT_MICRO_USD, API_MONTHLY_LIMIT_USD, API_OWNER_RESERVE_USD } from "../shared/api-monthly-budget";
import { ANTHROPIC_API_KEY_PREFIX, FACTORY_API_LIMIT_MICRO_USD, checkpointFactoryApiMonth, emptyFactoryApiState, factoryApiBudgetStatus, reserveFactoryApi, resolveFactoryApiUnknown, settleFactoryApi, unknownFactoryApi } from "../server/software-factory-api-budget";
import { factoryAnthropicAuthorityKey } from "../server/software-factory-model-routes";
import { factoryAnthropicMonthlyBudgetMicroUsd, officeAnthropicMonthlyBudgetMicroUsd } from "../server/software-factory-anthropic-ledger";
import { FACTORY_POLICY } from "../server/software-factory";
import { createSoftwareFactorySchemaSql } from "../server/software-factory-store";

const sha = "a".repeat(64), now = "2027-01-10T00:00:00.000Z", M = 1_000_000;
const exposure = () => ({ configured: true, fixedCents: 0, spentCents: 0, reservedCents: 0, unknown: false, parents: [] as any[] });
const checkpoint = (month: string, extra = {}) => ({ month, evidenceSha256: sha, reconciledAt: `${month}-01T00:00:00.000Z`, externalSpentMicroUsd: 0, externalReservedMicroUsd: 0, externalUnknownReservations: 0, complete: true as const, ...extra });
function fixture(extra = {}) { const state = emptyFactoryApiState(), base = exposure(); checkpointFactoryApiMonth(state, base, checkpoint("2027-01", extra), now); return { state, base }; }
const call = (key: string, usd: number) => ({ key, requestSha256: sha, maximumMicroUsd: Math.round(usd * M), consumer: "other" as const });
const spend = (f: ReturnType<typeof fixture>, key: string, usd: number, at = now) => { reserveFactoryApi(f.state, f.base, call(key, usd), at); settleFactoryApi(f.state, key, { actualMicroUsd: Math.round(usd * M), evidenceSha256: sha }, at); };
const claude = (name: string) => ANTHROPIC_API_KEY_PREFIX + name;

test("one constant: 150 + 100 = 250 everywhere; the 50 reserve is outside it", () => {
  assert.equal(API_MONTHLY_LIMIT_USD, 250); assert.equal(API_MONTHLY_LIMIT_CENTS, 25_000);
  assert.equal(FACTORY_API_LIMIT_MICRO_USD, API_MONTHLY_LIMIT_MICRO_USD); assert.equal(FACTORY_POLICY.monthlyLimitCents, API_MONTHLY_LIMIT_CENTS);
  assert.equal(FACTORY_POLICY.maxJobCents, 10_000);
  // The stored CHECK bounds only the fixed cost, so an existing database needs no migration.
  assert.match(createSoftwareFactorySchemaSql(), /fixed_cents BETWEEN 0 AND 10000/); assert.doesNotMatch(createSoftwareFactorySchemaSql(), /CHECK\((spent|reserved)_cents<=/);
});

test("OpenAI stops at 150 with Claude unused, Claude at 100 with OpenAI unused, both at 250", () => {
  const f = fixture();
  spend(f, "api:1", 90); spend(f, "api:2", 60);
  assert.throws(() => reserveFactoryApi(f.state, f.base, call("api:3", 0.000001), now), /BUDGET_EXHAUSTED/);
  let status = factoryApiBudgetStatus(f.state, f.base, now);
  assert.equal(status.remainingMicroUsd, 100 * M); assert.equal(status.providers.openai.remainingMicroUsd, 0); assert.equal(status.paidAdmissionReady, true);
  spend(f, claude("1"), 100);
  assert.throws(() => reserveFactoryApi(f.state, f.base, call(claude("2"), 0.000001), now), /BUDGET_EXHAUSTED/);
  status = factoryApiBudgetStatus(f.state, f.base, now);
  assert.equal(status.remainingMicroUsd, 0); assert.equal(status.paidAdmissionReady, false);
  assert.deepEqual(status.ownerReserve, { usd: 50, status: "requires_owner_approval" });
  const g = fixture(); spend(g, claude("1"), 100);
  assert.throws(() => reserveFactoryApi(g.state, g.base, call(claude("2"), 1), now), /BUDGET_EXHAUSTED/);
  assert.equal(reserveFactoryApi(g.state, g.base, call("api:1", 100), now).admitted, true);
});

test("children of Factory jobs, open and unknown holds and external amounts all count against their provider", () => {
  const f = fixture({ externalSpentMicroUsd: 20 * M, externalReservedMicroUsd: 10 * M }), jobId = randomUUID(), fence = randomUUID();
  f.base.reservedCents = 10_000; f.base.parents = [{ jobId, fence, status: "running", maximumCents: 10_000, leaseExpiresAt: "2027-01-10T00:05:00.000Z" }];
  assert.equal(reserveFactoryApi(f.state, f.base, { ...call("api:child", 90), parent: { jobId, fence } }, now).admitted, true);
  assert.equal(factoryApiBudgetStatus(f.state, f.base, now).providers.openai.usedMicroUsd, 120 * M);
  assert.throws(() => reserveFactoryApi(f.state, f.base, call("api:web", 31), now), /BUDGET_EXHAUSTED/);
  assert.equal(reserveFactoryApi(f.state, f.base, call("api:web", 30), now).admitted, true);
  assert.throws(() => reserveFactoryApi(f.state, f.base, { ...call("api:child2", 1), parent: { jobId, fence } }, now), /BUDGET_EXHAUSTED/);
  assert.equal(reserveFactoryApi(f.state, f.base, { ...call(claude("child"), 5), parent: { jobId, fence } }, now).admitted, true);
});

test("month boundary: settled spending resets, open holds carry, resolved unknowns count in full", () => {
  const f = fixture(), feb = "2027-02-01T00:00:00.000Z";
  spend(f, "api:jan", 100); reserveFactoryApi(f.state, f.base, call("api:lost", 20), now); unknownFactoryApi(f.state, "api:lost");
  checkpointFactoryApiMonth(f.state, f.base, checkpoint("2027-02"), feb);
  assert.equal(factoryApiBudgetStatus(f.state, f.base, feb).providers.openai.usedMicroUsd, 20 * M);
  resolveFactoryApiUnknown(f.state, { holdSha256: sha, source: "api-reservation", reservationKey: "api:lost", settledMicroUsd: 20 * M, evidenceSha256: sha }, feb);
  assert.equal(factoryApiBudgetStatus(f.state, f.base, feb).providers.openai.usedMicroUsd, 20 * M);
  assert.equal(factoryApiBudgetStatus(f.state, f.base, "2027-03-01T00:00:00.000Z").providers.openai.usedMicroUsd, 0);
});

test("Claude keys are labelled; the office and factory variables fail closed above 100", () => {
  assert.ok(factoryAnthropicAuthorityKey("x").startsWith(ANTHROPIC_API_KEY_PREFIX));
  assert.match(readFileSync(new URL("../server/office-anthropic-credits.ts", import.meta.url), "utf8"), /const apiKey = ANTHROPIC_API_KEY_PREFIX \+/);
  assert.equal(factoryAnthropicMonthlyBudgetMicroUsd({ FACTORY_ANTHROPIC_MONTHLY_BUDGET_USD: "70" } as any), 70 * M);
  assert.equal(officeAnthropicMonthlyBudgetMicroUsd({ OFFICE_ANTHROPIC_MONTHLY_BUDGET_USD: "30" } as any), 30 * M);
  assert.equal(officeAnthropicMonthlyBudgetMicroUsd({} as any), 0);
  for (const value of ["101", "150", "-1", "x"]) {
    assert.throws(() => factoryAnthropicMonthlyBudgetMicroUsd({ FACTORY_ANTHROPIC_MONTHLY_BUDGET_USD: value } as any), /BUDGET_INVALID/);
    assert.throws(() => officeAnthropicMonthlyBudgetMicroUsd({ OFFICE_ANTHROPIC_MONTHLY_BUDGET_USD: value } as any), /BUDGET_INVALID/);
  }
});

const files = (dir: string): string[] => readdirSync(dir).flatMap(name => { const path = join(dir, name); return statSync(path).isDirectory() ? (name === "office-api-budget-v6" ? [] : files(path)) : /\.(ts|tsx|mjs)$/.test(name) ? [path] : []; });
test("source inventory: the reserve is display only and no OpenAI/Claude generation call bypasses the authority", () => {
  assert.equal(API_OWNER_RESERVE_USD, 50);
  const sources = ["server", "script", "shared", "client/src"].flatMap(files).map(path => ({ path, text: readFileSync(path, "utf8") }));
  const using = (pattern: RegExp) => sources.filter(s => pattern.test(s.text)).map(s => s.path).sort();
  assert.deepEqual(using(/API_OWNER_RESERVE_USD/), ["client/src/components/software-factory-panel.tsx", "server/software-factory-api-budget.ts", "shared/api-monthly-budget.ts"]);
  assert.deepEqual(using(/ownerReserve/), ["server/software-factory-api-budget.ts"]);
  assert.deepEqual(using(/new OpenAI\(/).filter(path => !/guardFactoryOpenAiClient/.test(readFileSync(path, "utf8"))), []);
  // Raw endpoints: every file here is a guarded transport or the free token-count endpoint. A new one needs review.
  assert.deepEqual(using(/https:\/\/api\.openai\.com/), ["server/ai-provider-credit-cooldown.ts", "server/factory-api-sdk.ts", "server/kong-cloud-budget.ts", "server/office-openai.ts",
    "server/software-factory-openai-count.ts", "server/software-factory-openai-transport.ts", "server/software-factory-openai.ts"]);
  assert.deepEqual(using(/https:\/\/api\.anthropic\.com/), ["server/kong-api-checks.ts", "server/office-anthropic-credits.ts", "server/software-factory-anthropic.ts"]);
  // Reviewed 2026-12-31: the only paid call there is a new session. It starts after the whole maximum is set aside in both budgets, with its own limit.
  const checks = readFileSync("server/kong-api-checks.ts", "utf8"), paid = checks.split('claude("POST", "sessions",');
  assert.equal(paid.length, 2);
  assert.match(paid[0], /if \(!await deps\.money\.hold\(key, KONG_API_CHECK_HOLD_MICRO_USD\)/); assert.match(paid[1].slice(0, 400), /budget: \{ type: "limit"/);
  assert.match(readFileSync("server/kong-check-money.ts", "utf8"), /if \(!await authority\.reserve\(/);
});
