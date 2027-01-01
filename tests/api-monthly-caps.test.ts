import { policyOpenAiPrice } from "../server/ai-model-pricing";
import { createScoutMoney } from "../server/scouts-kong-money";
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
    "server/scouts-kong-money.ts", "server/software-factory-openai-count.ts", "server/software-factory-openai-transport.ts", "server/software-factory-openai.ts"]);
  // "Scouts KONG" has one paid call, because the guarded transport has no price for web search. Its behaviour is tested below.
  const scouts = readFileSync("server/scouts-kong-money.ts", "utf8"); assert.equal(scouts.match(/api\.openai\.com/gi)?.length, 1); assert.equal(scouts.match(/\bfetch\)?\(/g)?.length, 1, "one way out");
  assert.ok(scouts.indexOf("await hold(input.key, input.purpose, maximum)") > 0 && scouts.indexOf("await hold(input.key") < scouts.indexOf("https://api.openai.com/v1/responses"));
  assert.deepEqual(using(/https:\/\/api\.anthropic\.com/), ["server/kong-api-checks.ts", "server/office-anthropic-credits.ts", "server/software-factory-anthropic.ts"]);
  // Reviewed 2026-12-31: the only paid call there is a new session. It starts after the whole maximum is set aside in both budgets, with its own limit.
  const checks = readFileSync("server/kong-api-checks.ts", "utf8"), paid = checks.split('claude("POST", "sessions",');
  assert.equal(paid.length, 2);
  assert.match(paid[0], /if \(!await deps\.money\.hold\(key, KONG_API_CHECK_HOLD_MICRO_USD\)/); assert.match(paid[1].slice(0, 400), /budget: \{ type: "limit"/);
  assert.match(readFileSync("server/kong-check-money.ts", "utf8"), /if \(!await authority\.reserve\(/);
});

/** The accounts of "Scouts KONG" in memory, with the answers that each of them gives. */
function scoutsMoney(over: { monthly?: boolean; shared?: boolean; input?: number } = {}) {
  const spend: any[] = [], reserved: Array<[string, string, number]> = [], order: string[] = [], rows = new Map<string, any>(), now = Date.parse("2027-01-15T15:00:00Z"); let calls = 0;
  const query = async (sql: string, values: any[] = []) => { if (/^INSERT INTO scout_spend/.test(sql)) { spend.push({ key: values[0], maximum: values[4], actual: null }); return { rows: [] }; } if (/^UPDATE scout_spend/.test(sql)) { const row = spend.find(item => item.key === values[0]); if (row && values.length > 1) row.actual = values[1]; return { rows: [] }; } if (/^SELECT 1 FROM scout_spend/.test(sql)) return { rows: spend.filter(item => item.key === values[0]) }; if (/GROUP BY 1/.test(sql)) return { rows: [] }; const n = spend.reduce((sum, row) => sum + (row.actual ?? row.maximum), 0); return { rows: [{ n, today: n, over: spend.some(row => row.actual > row.maximum) }] }; };
  const store = { run: async (work: any) => work({ query, release() {} }), settings: async () => ({}) } as any, price = policyOpenAiPrice("gpt-6-luna", {})!;
  const ledger = { reserve: async (input: any) => { if (over.shared === false) throw Error("CREDIT_UNAVAILABLE"); reserved.push(["shared", input.key, input.maximumMicroUsd]); order.push("shared"); rows.set(input.key, { status: "reserved", reservedMicroUsd: input.maximumMicroUsd }); return { admitted: true, reservation: {} }; }, settle: async (input: any) => { Object.assign(rows.get(input.key), { status: "settled", actualMicroUsd: input.actualMicroUsd }); }, reservation: async (key: string) => rows.get(key) ?? null, executionWindow: async () => 1000, paceSnapshot: async () => ({ ledgerId: "x", grantMicroUsd: 150e6, observedAt: "2027-01-01T00:00:00.000Z", expiresAt: "2027-02-01T00:00:00.000Z", rows: [] }) } as any;
  const authority = { reserve: async (key: string, _sha: string, n: number) => { if (over.monthly === false) return false; reserved.push(["monthly", key, n]); order.push("monthly"); return true; }, settle: async () => true, left: async () => 150e6 };
  const money = createScoutMoney({ owner: "o", store, now: () => now, accounts: async () => ({ ledger, authority, price, apiKey: "sk-test-not-a-real-key-000000" }), fetch: (async () => { calls++; order.push("call"); return Response.json({ id: "r", model: "gpt-6-luna", status: "completed", usage: { input_tokens: over.input ?? 200_000, output_tokens: 1000, total_tokens: (over.input ?? 200_000) + 1000, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } }, output: [{ type: "web_search_call", action: {} }, { type: "message", content: [{ type: "output_text", text: "{}" }] }] }); }) as typeof fetch });
  return { money, reserved, order, spend, calls: () => calls, search: (key: string) => money.call({ purpose: "p", key, system: "s", input: "i", maxOutputTokens: 1000, search: { blocked: [] } }).then(() => "ok", (error: any) => error.code as string) };
}
test("source inventory, Scouts KONG: nothing leaves before its whole maximum is set aside in both accounts, and a refusal of either stops it", async () => {
  const good = scoutsMoney(); assert.equal(await good.search("a"), "ok"); assert.deepEqual(good.order, ["monthly", "shared", "call"]); for (const [account, , amount] of good.reserved) assert.equal(amount, 74_500, `${account}: 256,000 tokens at the dearest rate, the answer and one search`); assert.deepEqual(good.spend.map(row => [row.maximum, row.actual]), [[74_500, 30_500]]); assert.equal(await good.search("a"), "REPEATED"); assert.equal(good.calls(), 1);
  for (const refusal of [{ monthly: false }, { shared: false }]) { const no = scoutsMoney(refusal); assert.equal(await no.search("a"), "NO_MONEY"); assert.equal(no.calls(), 0); assert.deepEqual(no.spend.map(row => row.actual), [0]); }
});
test("source inventory, Scouts KONG: 2 USD a day is never passed", async () => {
  const day = scoutsMoney(), ends: string[] = []; for (let index = 0; index < 90; index++) ends.push(await day.search(`k${index}`)); const spent = day.spend.reduce((sum, row) => sum + row.actual, 0); assert.ok(spent <= 2_000_000 && spent > 1_900_000, String(spent)); assert.equal(day.calls(), ends.filter(end => end === "ok").length); assert.equal(ends.at(-1), "NO_MONEY");
});
