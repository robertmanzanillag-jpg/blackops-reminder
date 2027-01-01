// A UTC month that nobody opened: said plainly, once, and without leaving a hold. Everything here is invented.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { alertBody, alertTitle, notifyAlerts } from "../script/credit-pacer-notify";
import { createAsistenteOperatorComposition } from "../server/software-factory-asistente-operator";
import { companyOrderJob } from "../server/software-factory-company";
import { createSharedOpenAiCreditLedger, type SharedCreditState } from "../server/shared-openai-credit-ledger";
import { factoryMonthClosed, readClosedFactoryMonth } from "../server/software-factory-month";

const at = new Date("2026-11-19T12:00:00Z"), owner = "invented-owner", ownerKey = createHash("sha256").update(owner).digest("hex");
const project: any = { id: "asistente", repo: "robertmanzanillag-jpg/blackops-reminder", testCommand: "", buildCommand: "", stagingUrl: "", productionUrl: "", healthUrl: "", rollbackCommand: "", journeys: ["office-session-login", "office-company-navigation"], automaticRelease: false, providerSupportsRelease: false, providerSupportsRollback: false, rehearsalRunIds: [] };
const order: any = { id: "order-1", text: "Improve office search ranking", createdAt: at.toISOString(), assignees: [{ agentId: "code", status: "en_curso", note: "" }] };
async function fixture(store: object) {
  let state: SharedCreditState = { version: 1, grant: null, lastObservedAt: null, reservations: [] }, reserved = 0;
  const ledger = createSharedOpenAiCreditLedger({ now: () => at, maximumGrantObservationAgeMs: 60_000, transact: async fn => { const copy = structuredClone(state), out = fn(copy); state = copy; return out; },
    grant: { id: "grant", accountScope: "invented", availableMicroUsd: 1_000_000, observedAt: at.toISOString(), expiresAt: "2026-11-20T00:00:00Z", verificationEvidenceId: "verified" } }); await ledger.initialize();
  const input = companyOrderJob(order, project, 1), counted = { ...ledger, reserve: async (row: any) => { reserved++; return ledger.reserve(row); } };
  const config: any = { owner, projectId: "asistente", baseBranch: "main", checks: { trigger: "push", workflowId: 1, workflowPath: ".github/workflows/factory-candidate-checks.yml", workflowSha256: "a".repeat(64), jobName: "isolated", testStep: "tests", buildStep: "build", browserStep: "browser" }, ui: undefined, archiveHosts: ["fixture.blob.core.windows.net"], reservations: { discover: 1, build: 2, simulate: 1, review: 2 }, maxInputTokens: 1000, maxOutputTokens: 100, maxDraftPullRequestsPerDay: 2, orders: [], autoAdmit: { enabled: true, since: "2026-11-01T00:00:00.000Z" } };
  const deps: any = { store: { status: async () => ({ configured: true, paused: false, limitCents: 25_000, fixedCents: 0, spentCents: 0, reservedCents: 0 }), projectByOwnerKey: async () => project, list: async () => [], enqueue: async () => { throw Error("FACTORY_API_RECONCILIATION_REQUIRED"); }, ...store }, apiPrice: { model: "gpt-6-astra", inputNanoUsdPerToken: 1, outputNanoUsdPerToken: 1, cachedInputNanoUsdPerToken: 0, cacheWrite30mNanoUsdPerToken: 1, cacheWrite12hNanoUsdPerToken: 1, maxInputTokens: 1_049_600, validUntil: "2026-11-20T00:00:00Z", evidenceSha256: "a".repeat(64) }, credits: { ledger: counted, pricing: { model: "gpt-6-astra", inputNanoUsdPerToken: 1, outputNanoUsdPerToken: 1, validUntil: "2026-11-20T00:00:00Z" } }, readOrders: async () => [order], githubRequest: async () => { throw Error("NO_GITHUB"); }, modelRequest: async () => { throw Error("NO_PAID_CALL"); }, download: fetch, now: () => at };
  return { admit: () => createAsistenteOperatorComposition(config, deps).admitWithinCredits(owner, input), reserved: () => reserved, holds: () => state.reservations.length };
}
test("a closed or half-open month refuses before any hold exists", async () => {
  const shut = await fixture({ status: async () => ({ configured: false, paused: true }) }); await assert.rejects(shut.admit(), /^Error: FACTORY_MONTH_CLOSED$/); assert.equal(shut.reserved(), 0);
  const half = await fixture({ apiBudgetStatus: async () => ({ reason: "FACTORY_API_RECONCILIATION_REQUIRED" }) }); await assert.rejects(half.admit(), /^Error: FACTORY_MONTH_CLOSED$/); assert.equal(half.reserved(), 0);
  assert.deepEqual(["FACTORY_MONTH_UNINITIALIZED", "FACTORY_API_RECONCILIATION_REQUIRED", "FACTORY_API_READY", "FACTORY_API_BUDGET_EXHAUSTED", undefined].map(factoryMonthClosed), [true, true, false, false, false]);
});
test("when the queue refuses and the hold was certainly given back, the real reason is said", async () => {
  const f = await fixture({}); await assert.rejects(f.admit(), /^Error: FACTORY_API_RECONCILIATION_REQUIRED$/); assert.equal(f.reserved(), 1); assert.equal(f.holds(), 0);
  const private_ = await fixture({ enqueue: async () => { throw Error("postgres://user:pass@host"); } }); await assert.rejects(private_.admit(), /^Error: FACTORY_OPERATOR_ADMISSION_UNCONFIRMED$/); assert.equal(private_.holds(), 0);
  let reads = 0; const blind = await fixture({ list: async () => { if (reads++ > 1) throw Error("x"); return []; }, enqueue: async () => { reads = 9; throw Error("FACTORY_BUDGET_UNAVAILABLE"); } }); await assert.rejects(blind.admit(), /ADMISSION_UNCONFIRMED/); assert.equal(blind.holds(), 1, "an unreadable queue keeps its hold, as before");
});
test("the owner is told once for each month, and never where the factory was not used", async () => {
  const now = Date.parse("2027-02-01T00:04:00Z"); let months = ["2027-01"], checkpoints: unknown = [{ month: "2027-01" }], tables = true;
  const query = async (sql: string, values?: unknown[]) => { if (values) assert.deepEqual(values, [ownerKey]); assert.match(sql, /^SELECT/); return { rows: /to_regclass/.test(sql) ? [{ budget: tables ? "x" : null, authority: "x" }] : /budget/.test(sql) ? months.map(month => ({ month })) : [{ checkpoints }] } as any; }, read = () => readClosedFactoryMonth(query, owner, now);
  const notice = (await read())!; assert.equal(notice.id, "mes-2027-02"); months.push("2027-02"); assert.ok(await read(), "half open is still closed"); checkpoints = [{ month: "2027-02" }]; assert.equal(await read(), null);
  months = []; assert.equal(await read(), null); tables = false; assert.equal(await read(), null);
  assert.equal(alertTitle(notice), "Presupuesto API: falta abrir el mes 2027-02 [mes-2027-02]"); assert.match(alertBody(notice), /api-month-init[\s\S]*api-checkpoint/);
  const issues: Array<{ title: string }> = [], github = (async (url: string, init?: RequestInit) => { if (/labels$/.test(url)) return Response.json({}, { status: 422 }); if (init?.method !== "POST") return Response.json(issues); issues.push(JSON.parse(String(init.body))); return Response.json({ labels: ["budget"] }, { status: 201 }); }) as typeof fetch;
  const tell = () => notifyAlerts([notice], { token: "t", repository: "o/r", fetch: github }); assert.deepEqual([await tell(), await tell()], [{ created: 1, existing: 0 }, { created: 0, existing: 1 }]); assert.equal(issues.length, 1);
});
test("the job asks about the month before it builds anything, and a closed one is not a failure", () => {
  const script = readFileSync(new URL("../script/software-factory-once.ts", import.meta.url), "utf8"); assert.ok(script.indexOf("factoryMonthClosed(month.reason)") > 0 && script.indexOf("factoryMonthClosed(month.reason)") < script.indexOf("await createFactoryWorkerOptions("));
  assert.match(script, /factoryMonthClosed\(month\.reason\)\) \{ await store\.heartbeat\(`factory-github-/, "silent for six hours, the Replit standby would take its orders");
});
