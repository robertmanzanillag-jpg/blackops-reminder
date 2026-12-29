import test from "node:test";
import assert from "node:assert/strict";
import { createSoftwareFactoryOperatorRuntime } from "../server/software-factory-asistente-runtime";

test("production startup fails closed after a Docker preflight failure", async () => {
  let runs = 0;
  const logs: string[] = [];
  const runtime = createSoftwareFactoryOperatorRuntime({
    enabled: true, production: true,
    prepare: async () => { throw Error("ISOLATED_IMAGE_UNAVAILABLE"); },
    run: async () => { runs++; },
    now: () => new Date("2026-12-14T00:00:00.000Z"),
    log: message => logs.push(message),
  });
  await runtime.start();
  assert.deepEqual(runtime.getStatus(), {
    state: "blocked", code: "ISOLATED_IMAGE_UNAVAILABLE", checkedAt: "2026-12-14T00:00:00.000Z",
  });
  assert.equal(runs, 0);
  assert.deepEqual(logs, ["Factory operator blocked: ISOLATED_IMAGE_UNAVAILABLE"]);
});

test("production startup prepares one worker only and shutdown aborts its loop", async () => {
  let prepares = 0, receivedSignal: AbortSignal | undefined;
  const runtime = createSoftwareFactoryOperatorRuntime({
    enabled: true, production: true,
    prepare: async () => { prepares++; return { private: true }; },
    run: async (_worker, signal) => { receivedSignal = signal; await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true })); },
    now: () => new Date("2026-12-14T00:00:00.000Z"),
  });
  await Promise.all([runtime.start(), runtime.start()]);
  assert.equal(prepares, 1);
  assert.equal(runtime.getStatus().state, "ready");
  runtime.stop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(receivedSignal?.aborted, true);
});

test("development startup never prepares or runs the production operator", async () => {
  let prepares = 0;
  const runtime = createSoftwareFactoryOperatorRuntime({
    enabled: true, production: false,
    prepare: async () => { prepares++; return {}; },
    run: async () => {},
    now: () => new Date("2026-12-14T00:00:00.000Z"),
  });
  await runtime.start();
  assert.equal(prepares, 0);
  assert.equal(runtime.getStatus().state, "disabled");
  assert.equal(runtime.getStatus().code, "FACTORY_OPERATOR_PRODUCTION_ONLY");
});

test("preflight reports only recognized causes and always blocks admission", async () => {
  const cases = [
    [Error("FACTORY_DOCKER_BASE_FINGERPRINT_MISMATCH"), "FACTORY_DOCKER_BASE_FINGERPRINT_MISMATCH"],
    [Error("FACTORY_FIXED_COST_RESERVATION_REQUIRED"), "FACTORY_FIXED_COST_RESERVATION_REQUIRED"],
    [Error("CREDIT_POSTGRES_REQUIRED"), "CREDIT_POSTGRES_REQUIRED"],
    [new DOMException("private detail", "TimeoutError"), "FACTORY_OPERATOR_PREFLIGHT_TIMEOUT"],
    [Object.assign(Error("private path"), { code: "ENOENT" }), "FACTORY_OPERATOR_PATH_MISSING"],
    [Object.assign(Error("private detail"), { code: "ERR_MODULE_NOT_FOUND" }), "FACTORY_OPERATOR_MODULE_MISSING"],
    [Error("FACTORY_PRIVATE_DETAILS"), "FACTORY_OPERATOR_PREFLIGHT_FAILED"],
    [Object.defineProperty(Error(), "message", { get() { throw Error("private"); } }), "FACTORY_OPERATOR_PREFLIGHT_FAILED"],
  ] as const;
  for (const [error, code] of cases) {
    const logs: string[] = [];
    let runs = 0;
    const runtime = createSoftwareFactoryOperatorRuntime({
      enabled: true, production: true,
      prepare: async () => { throw error; },
      run: async () => { runs++; },
      log: message => logs.push(message),
    });
    await runtime.start();
    assert.equal(runs, 0);
    assert.equal(runtime.getStatus().state, "blocked");
    assert.equal(runtime.getStatus().code, code);
    assert.deepEqual(logs, ["Factory operator blocked: " + code]);
  }
});

test("loop failures after startup do not masquerade as failed preflight", async () => {
  for (const run of [async () => { throw Error("private"); }, () => { throw Error("private"); }]) {
    const runtime = createSoftwareFactoryOperatorRuntime({
      enabled: true, production: true, prepare: async () => ({}), run,
    });
    await runtime.start();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(runtime.getStatus().state, "blocked");
    assert.equal(runtime.getStatus().code, "FACTORY_OPERATOR_WORKER_STOPPED");
  }
});

import { deriveConfig } from "../script/shared-credit-config-from-db";
import { ledgerOwner } from "../script/shared-credit-grant";
import { councilOwnerKey, type CouncilPool } from "../server/agent-council-store";

test("database credit discovery reports expiry or a connection cut without running the worker", async t => {
  const now = new Date("2026-12-26T05:00:00Z");
  const past = now.toISOString(), future = "2027-01-01T00:00:00Z";
  const scope = "test-only";
  const cases = [
    { name: "expired grant", expiry: past, expected: "GRANT_EXPIRED" },
    { name: "expired rates stop before database", pricing: past, expected: "PRICING_EXPIRED" },
    { name: "driver connection timeout", error: Error("Connection terminated due to connection timeout"), expected: "FACTORY_OPERATOR_DATABASE_TIMEOUT" },
    { name: "connection interrupted", error: Error("Connection terminated unexpectedly"), expected: "FACTORY_OPERATOR_DATABASE_DISCONNECTED" },
    { name: "PostgreSQL disconnect", error: Object.assign(Error("unsafe details"), {code: "08006"}), expected: "FACTORY_OPERATOR_DATABASE_DISCONNECTED" },
    { name: "PostgreSQL shutdown", error: Object.assign(Error("unsafe details"), {code: "57P01"}), expected: "FACTORY_OPERATOR_DATABASE_DISCONNECTED" },
    { name: "unknown timeout source", error: Object.assign(Error("unsafe details"), {code: "ETIMEDOUT"}), expected: "FACTORY_OPERATOR_PREFLIGHT_FAILED" },
    { name: "unrecognized error suffix", error: Error("GRANT_EXPIRED unsafe details"), expected: "FACTORY_OPERATOR_PREFLIGHT_FAILED" },
    { name: "ordinary database failure", error: Error("unsafe details"), expected: "FACTORY_OPERATOR_PREFLIGHT_FAILED" },
  ];
  for (const item of cases) await t.test(item.name, async () => {
    let connected = 0, released = 0, runs = 0;
    const log: string[] = [], statements: string[] = [];
    const pool: CouncilPool = { async connect() {
      connected++;
      return { async query(sql) {
        statements.push(sql);
        if (!sql.startsWith("SELECT")) return { rows: [] };
        if (item.error) throw item.error;
        return { rows: [{ owner_key: councilOwnerKey(ledgerOwner(scope)), grant: { accountScope: scope, expiresAt: item.expiry ?? future } }] };
      }, release() { released++; } };
    } };
    const runtime = createSoftwareFactoryOperatorRuntime({
      enabled: true, production: true,
      prepare: () => deriveConfig(pool, {
        OFFICE_OPENAI_MODEL: "fixture", OFFICE_SHARED_CREDIT_INPUT_USD_PER_MILLION: "1",
        OFFICE_SHARED_CREDIT_OUTPUT_USD_PER_MILLION: "1", OFFICE_SHARED_CREDIT_PRICING_VALID_UNTIL: item.pricing ?? future,
      }, now),
      run: async () => { runs++; }, log: line => log.push(line),
    });
    await runtime.start();
    assert.equal(runtime.getStatus().state, "blocked");
    assert.equal(runtime.getStatus().code, item.expected);
    assert.equal(connected, item.pricing ? 0 : 1);
    assert.equal(released, connected);
    assert.ok(statements.every(s => /^(BEGIN READ ONLY|SET LOCAL |SELECT |COMMIT|ROLLBACK)/.test(s)));
    assert.deepEqual(log, ["Factory operator blocked: " + item.expected]);
    assert.equal(runs, 0);
  });
});
