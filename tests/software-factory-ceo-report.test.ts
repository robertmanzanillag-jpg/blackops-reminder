import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createSharedOpenAiCreditLedger, type SharedCreditState, type VerifiedCreditGrant } from "../server/shared-openai-credit-ledger";
import type { FactoryJob, FactoryOutcome } from "../server/software-factory-store";
import { createSoftwareFactoryCeoReportProcessor, CEO_REPORT_JOB_KEY, CEO_REPORT_ORDER_ID } from "../server/software-factory-ceo-report";
import { factoryCeoReportOrderRevision } from "../server/software-factory-ceo-report-evidence";

const OWNER = "ceo-report-fixture-owner";
const NOW = "2026-12-13T12:00:00.000Z";
const MODEL = "fixture-model-2026-11-01";
const RESERVATION_CENTS = 50;
const order = {
  id: CEO_REPORT_ORDER_ID,
  createdAt: NOW,
  text: "Prepara un informe ejecutivo de prueba.",
  placedBy: { userId: OWNER, role: "owner" },
  scope: "company",
} as const;
const revision = factoryCeoReportOrderRevision(order.id, order.createdAt, order.text);

function json(value: unknown) {
  return new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
}

function createModelRequest(options: { failAfterDispatch?: boolean } = {}) {
  let dispatches = 0;
  const request = async (url: string) => {
    if (url.endsWith("/input_tokens")) return json({ object: "response.input_tokens", input_tokens: 100 });
    dispatches++;
    if (options.failAfterDispatch) throw new Error("synthetic transport loss after request submission");
    return json({
      id: "resp_ceo_report_fixture_20261213",
      object: "response",
      model: MODEL,
      status: "completed",
      service_tier: "default",
      error: null,
      incomplete_details: null,
      usage: {
        input_tokens: 100,
        output_tokens: 20,
        total_tokens: 120,
        input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 0 },
      },
      output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Informe sintético validado." }] }],
    });
  };
  return { request, dispatches: () => dispatches };
}

async function createHarness(options: { availableMicroUsd?: number; failAfterDispatch?: boolean } = {}) {
  const grant: VerifiedCreditGrant = {
    id: "fixture-grant",
    accountScope: "fixture-openai-account",
    availableMicroUsd: options.availableMicroUsd ?? 1_000_000,
    observedAt: NOW,
    expiresAt: "2027-01-01T00:00:00.000Z",
    verificationEvidenceId: "fixture-verification",
  };
  let state: SharedCreditState = { version: 1, grant: null, lastObservedAt: null, reservations: [] };
  const ledger = createSharedOpenAiCreditLedger({
    grant,
    now: () => new Date(NOW),
    maximumGrantObservationAgeMs: 60_000,
    transact: async mutate => {
      const next = structuredClone(state);
      const result = mutate(next);
      state = next;
      return result;
    },
  });
  await ledger.initialize();

  let job: FactoryJob | undefined;
  const store = {
    async getByKey(_owner: string, key: string) {
      return job?.key === key ? structuredClone(job) : undefined;
    },
    async expireJob() { return false; },
    async admitCeoReport(ownerId: string, orderId: string, reservedCents: number) {
      assert.equal(ownerId, OWNER);
      assert.equal(orderId, CEO_REPORT_ORDER_ID);
      assert.equal(reservedCents, RESERVATION_CENTS);
      if (job) return structuredClone(job);
      job = {
        id: "00000000-0000-4000-8000-000000000645",
        ownerKey: createHash("sha256").update(OWNER).digest("hex"),
        month: NOW.slice(0, 7),
        key: CEO_REPORT_JOB_KEY,
        projectId: "ceo-report",
        kind: "ceo-report",
        reservedCents,
        payload: { companyOrder: { orderId, revision } },
        status: "pending",
        createdAt: NOW,
      };
      return structuredClone(job);
    },
    async claim(_workerId: string, input: { owner: string; kinds: readonly string[] }) {
      assert.equal(input.owner, OWNER);
      assert.deepEqual(input.kinds, ["ceo-report"]);
      if (!job || job.status !== "pending") return undefined;
      job = { ...job, status: "running", workerId: "fixture-worker", fence: "00000000-0000-4000-8000-000000000001", leaseExpiresAt: "2026-12-13T12:10:00.000Z" };
      return structuredClone(job);
    },
    async complete(claimed: FactoryJob, outcome: FactoryOutcome) {
      if (!job || job.status !== "running" || job.id !== claimed.id || job.fence !== claimed.fence) return false;
      job = { ...job, status: outcome.status, completedAt: NOW, result: structuredClone(outcome) };
      return true;
    },
  };

  const statefulOrder: Record<string, any> = { ...order };
  const council = {
    async load() { return { company: { orders: [structuredClone(statefulOrder)] } }; },
    async finishFactoryReportOrder(orderId: string, ownerId: string, evidence: any) {
      assert.equal(orderId, CEO_REPORT_ORDER_ID);
      assert.equal(ownerId, OWNER);
      if (statefulOrder.doneAt) {
        if (statefulOrder.evidence?.ref !== evidence.ref) throw new Error("FACTORY_CEO_REPORT_ORDER_CLOSED");
        return;
      }
      statefulOrder.doneAt = evidence.at;
      statefulOrder.evidence = structuredClone(evidence);
    },
  };

  const transport = createModelRequest({ failAfterDispatch: options.failAfterDispatch });
  const loadRuntime = async () => ({
    routes: [{
      provider: "openai" as const,
      ledger,
      model: {
        request: transport.request,
        model: MODEL,
        inputNanoUsdPerToken: 1_000,
        outputNanoUsdPerToken: 4_000,
        apiPrice: {
          model: MODEL,
          inputNanoUsdPerToken: 1_000,
          outputNanoUsdPerToken: 4_000,
          cachedInputNanoUsdPerToken: 100,
          cacheWrite30mNanoUsdPerToken: 1_250,
          cacheWrite12hNanoUsdPerToken: 2_000,
          maxInputTokens: 10_000,
          validUntil: "2027-01-01T00:00:00.000Z",
          evidenceSha256: "a".repeat(64),
        },
        pricingValidUntil: "2027-01-01T00:00:00.000Z",
        now: () => new Date(NOW),
        maxInputTokens: 10_000,
        timeoutMs: 120_000,
      },
    }],
    ledger,
    grant,
    reservationCents: RESERVATION_CENTS,
    maxOutputTokens: 100,
  });
  const createProcessor = (runtime = loadRuntime) => createSoftwareFactoryCeoReportProcessor({
    store: store as any,
    council: council as any,
    ownerId: () => OWNER,
    loadPolicy: async () => ({ reservationCents: RESERVATION_CENTS, maxInputTokens: 10_000, maxOutputTokens: 100 }),
    loadRuntime: runtime,
    loadReceiptLedger: async () => ledger,
    loadBrief: async () => "Resumen sintético para la prueba.",
  });
  return { ledger, store, council, transport, createProcessor, job: () => job && structuredClone(job), order: () => structuredClone(statefulOrder) };
}

test("only the configured owner can read or run the fixed CEO report", async () => {
  const h = await createHarness();
  const processor = h.createProcessor();
  await assert.rejects(() => processor.read("another-user"), /FACTORY_CEO_REPORT_OWNER_MISMATCH/);
  await assert.rejects(() => processor.run("another-user"), /FACTORY_CEO_REPORT_OWNER_MISMATCH/);
  assert.equal(h.transport.dispatches(), 0);
});

test("success persists the report and verifies its exact shared-credit receipt before closing the order", async () => {
  const h = await createHarness();
  const result = await h.createProcessor().run(OWNER);
  assert.equal(result.status, "completed");
  assert.equal(result.orderClosed, true);
  assert.equal(result.report?.text, "Informe sintético validado.");
  assert.equal(result.report?.receipt.status, "settled");
  assert.equal(result.report?.receipt.responseId, "resp_ceo_report_fixture_20261213");
  assert.equal(result.report?.receipt.actualMicroUsd, 10_000);
  assert.equal(result.report?.receipt.costCents, 1);
  assert.equal((await h.ledger.status()).spentMicroUsd, 10_000);
  assert.equal(h.job()?.status, "completed");
  assert.equal(h.order().doneAt, NOW);
  assert.equal(h.transport.dispatches(), 1);
});

test("processor restart returns the persisted result without a second model call or charge", async () => {
  const h = await createHarness();
  const first = await h.createProcessor().run(OWNER);
  assert.equal(first.status, "completed");
  const restarted = h.createProcessor(async () => { throw new Error("runtime must not load after completion"); });
  const second = await restarted.run(OWNER);
  assert.equal(second.status, "completed");
  assert.equal(second.report?.text, first.report?.text);
  assert.deepEqual(second.report?.receipt, first.report?.receipt);
  assert.equal(h.transport.dispatches(), 1);
  assert.equal((await h.ledger.status()).spentMicroUsd, 10_000);
});

test("insufficient shared credit blocks before provider dispatch and leaves the order open", async () => {
  const h = await createHarness({ availableMicroUsd: 100 });
  const result = await h.createProcessor().run(OWNER);
  assert.equal(result.status, "blocked");
  assert.equal(result.reasonCode, "CREDIT_UNAVAILABLE");
  assert.equal(h.transport.dispatches(), 0);
  assert.equal((await h.ledger.status()).spentMicroUsd, 0);
  assert.equal(h.order().doneAt, undefined);
});

test("provider failure after submission is unknown and cannot be replayed or close the order", async () => {
  const h = await createHarness({ failAfterDispatch: true });
  const processor = h.createProcessor();
  const result = await processor.run(OWNER);
  assert.equal(result.status, "unknown");
  assert.equal(result.reasonCode, "FACTORY_CEO_REPORT_OUTCOME_UNCONFIRMED");
  assert.equal(h.transport.dispatches(), 1);
  assert.equal((await h.ledger.status()).uncertain, true);
  assert.equal(h.order().doneAt, undefined);
  assert.equal((await processor.run(OWNER)).status, "unknown");
  assert.equal(h.transport.dispatches(), 1);
});
