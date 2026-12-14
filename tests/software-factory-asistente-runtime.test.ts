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
