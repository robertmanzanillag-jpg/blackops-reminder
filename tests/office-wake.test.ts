import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createOfficeWake, signOfficeWake, verifyOfficeWake, OFFICE_WAKE_MIN_INTERVAL_MS, OFFICE_WAKE_FACTORY_INTERVAL_MS } from "../server/office-wake";
import { buildOfficeChildEnv, parseOfficeFailureCode, parseOfficeResult, runOfficeChild } from "../server/office-wake-child";
import { handleOfficeWake } from "../server/office-wake-routes";
import { isPublicApiRequest } from "../server/user-context";

const SECRET = "s".repeat(40);
const ENV = { OFFICE_WAKE_ENABLED: "true", OFFICE_WAKE_SECRET: SECRET };
const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const signed = (body: string, at = NOW, secret = SECRET) => ({ rawBody: Buffer.from(body), timestamp: String(at), signature: signOfficeWake(body, at, secret) });
const verify = (body: string, overrides: Partial<ReturnType<typeof signed>> = {}, now = NOW) => {
  const request = { ...signed(body), ...overrides };
  return verifyOfficeWake(request.rawBody, request.signature, request.timestamp, SECRET, now);
};

test("a correctly signed wake is accepted and defaults to the auto target", () => {
  assert.deepEqual(verify('{"action":"wake"}'), { action: "wake", target: "auto", wait: false });
  assert.deepEqual(verify('{"action":"status","target":"both","wait":true}'), { action: "status", target: "both", wait: true });
  assert.throws(() => verify('{"action":"status","wait":"yes"}'), /OFFICE_WAKE_BODY_INVALID/);
});

test("wrong secret, altered body, stale clock, extra keys and unknown targets are refused", () => {
  assert.throws(() => verify('{"action":"wake"}', { signature: signOfficeWake('{"action":"wake"}', NOW, "x".repeat(40)) }), /OFFICE_WAKE_SIGNATURE_INVALID/);
  assert.throws(() => verify('{"action":"wake"}', { rawBody: Buffer.from('{"action":"wake","target":"both"}') }), /OFFICE_WAKE_SIGNATURE_INVALID/);
  assert.throws(() => verify('{"action":"wake"}', {}, NOW + 6 * 60_000), /OFFICE_WAKE_TIMESTAMP_STALE/);
  assert.throws(() => verify('{"action":"wake"}', { timestamp: "soon" }), /OFFICE_WAKE_TIMESTAMP_INVALID/);
  assert.throws(() => verify('{"action":"wake","command":"rm"}'), /OFFICE_WAKE_BODY_INVALID/);
  assert.throws(() => verify('{"action":"wake","target":"kong"}'), /OFFICE_WAKE_BODY_INVALID/);
  assert.throws(() => verify('{"action":"deploy"}'), /OFFICE_WAKE_BODY_INVALID/);
  assert.throws(() => verifyOfficeWake(Buffer.from("{}"), "sha256=0", String(NOW), "short", NOW), /OFFICE_WAKE_NOT_CONFIGURED/);
  assert.throws(() => verifyOfficeWake('{"action":"wake"}', "sha256=0", String(NOW), SECRET, NOW), /OFFICE_WAKE_BODY_INVALID/);
});

function harness(env: Record<string, string | undefined> = ENV) {
  let now = NOW, runs = 0, pokes = 0;
  let settle: { resolve: (value: { reason: string; cycles?: number }) => void; reject: (error: Error) => void } | undefined;
  let signal: AbortSignal | undefined;
  const wake = createOfficeWake({
    env, now: () => now,
    runOffice: received => { runs++; signal = received; return new Promise((resolve, reject) => { settle = { resolve, reject }; }); },
    pokeFactory: () => { pokes++; return { poked: true, operator: "FACTORY_OPERATOR_READY" }; },
    factoryOperator: () => "FACTORY_OPERATOR_READY",
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  return { wake, flush, advance: (ms: number) => { now += ms; }, counts: () => ({ runs, pokes }),
    finish: async (value: { reason: string; cycles?: number }) => { settle!.resolve(value); await flush(); },
    fail: async (code: string) => { settle!.reject(Error(code)); await flush(); }, signal: () => signal };
}

test("one cycle at a time: a second wake joins the running cycle instead of starting another", async () => {
  const h = harness();
  const first = await h.wake.request("auto");
  assert.equal(first.state, "started");
  assert.deepEqual(first.factory, { poked: true, operator: "FACTORY_OPERATOR_READY" });
  await h.flush();
  const second = await h.wake.request("both");
  assert.equal(second.state, "running");
  assert.equal(second.runId, first.runId);
  assert.equal(h.counts().runs, 1);
  await h.finish({ reason: "idle", cycles: 3 });
  const status = h.wake.status();
  assert.equal(status.state, "idle");
  assert.equal(status.last?.reason, "idle");
  assert.equal(status.last?.cycles, 3);
  assert.equal(status.last?.ok, true);
});

test("auto wakes respect the cooldown; an explicit target does not wait", async () => {
  const h = harness();
  await h.wake.request("auto"); await h.flush(); await h.finish({ reason: "deadline", cycles: 9 });
  h.advance(OFFICE_WAKE_MIN_INTERVAL_MS - 1000);
  assert.equal((await h.wake.request("auto")).state, "cooldown");
  assert.equal(h.counts().runs, 1);
  assert.equal((await h.wake.request("office")).state, "started");
  assert.equal(h.counts().runs, 2);
});

test("auto nudges the factory at most every two hours; factory-only never starts the office", async () => {
  const h = harness();
  await h.wake.request("auto"); await h.flush(); await h.finish({ reason: "idle" });
  h.advance(OFFICE_WAKE_MIN_INTERVAL_MS + 1);
  const again = await h.wake.request("auto"); await h.flush(); await h.finish({ reason: "idle" });
  assert.equal(again.factory?.poked, false);
  assert.equal(h.counts().pokes, 1);
  const only = await h.wake.request("factory");
  assert.equal(only.state, "idle");
  assert.equal(h.counts().pokes, 2);
  assert.equal(h.counts().runs, 2);
  h.advance(OFFICE_WAKE_FACTORY_INTERVAL_MS);
  await h.wake.request("auto");
  assert.equal(h.counts().pokes, 3);
});

test("a failed or unconfirmed cycle is recorded with a static code and never retried by itself", async () => {
  const h = harness();
  await h.wake.request("office"); await h.flush(); await h.fail("OFFICE_WAKE_MISSING_OFFICE_DATABASE_URL");
  assert.deepEqual([h.wake.status().last?.ok, h.wake.status().last?.reason], [false, "OFFICE_WAKE_MISSING_OFFICE_DATABASE_URL"]);
  await h.wake.request("office"); await h.flush(); await h.fail("postgres://user:password@host/db");
  assert.equal(h.wake.status().last?.reason, "OFFICE_WAKE_CYCLE_FAILED");
  await h.wake.request("office"); await h.flush(); await h.finish({ reason: "unconfirmed" });
  assert.equal(h.wake.status().last?.ok, false);
  assert.equal(h.counts().runs, 3);
});

test("disabled or half-configured wakes do nothing; stop aborts the running cycle", async () => {
  for (const env of [{}, { OFFICE_WAKE_ENABLED: "true" }, { OFFICE_WAKE_ENABLED: "true", OFFICE_WAKE_SECRET: "short" }, { OFFICE_WAKE_SECRET: SECRET }]) {
    const h = harness(env);
    assert.deepEqual(await h.wake.request("both"), { state: "disabled" });
    assert.deepEqual(h.wake.status(), { state: "disabled" });
    assert.deepEqual(h.counts(), { runs: 0, pokes: 0 });
  }
  const h = harness();
  await h.wake.request("office"); await h.flush();
  h.wake.stop();
  assert.equal(h.signal()?.aborted, true);
});

test("the route answers 503 when off, 401 without a valid signature, and runs the signed action", async () => {
  const h = harness();
  const call = (request: ReturnType<typeof signed>, env: Record<string, string | undefined> = ENV) =>
    handleOfficeWake({ env, now: NOW, wake: h.wake, ...request });
  assert.deepEqual(await call(signed('{"action":"wake"}'), {}), { status: 503, body: { code: "OFFICE_WAKE_DISABLED" } });
  assert.deepEqual(await call({ ...signed('{"action":"wake"}'), signature: "sha256=bad" }), { status: 401, body: { code: "OFFICE_WAKE_UNAUTHORIZED" } });
  assert.equal(h.counts().runs, 0);
  const started = await call(signed('{"action":"wake","target":"office"}'));
  assert.equal(started.status, 200);
  assert.equal((started.body as { state: string }).state, "started");
  const status = await call(signed('{"action":"status"}'));
  assert.equal((status.body as { state: string }).state, "running");
});

test("a held status stays open while the cycle runs and returns as soon as it ends", async () => {
  const h = harness();
  await h.wake.request("office"); await h.flush();
  const holds: number[] = [];
  let release: () => void = () => {};
  const call = (body: string, hold: (ms: number) => Promise<void>) => handleOfficeWake({ env: ENV, now: NOW, wake: h.wake, hold, ...signed(body) });
  // Hold expires first: still running.
  const expired = await call('{"action":"status","wait":true}', async ms => { holds.push(ms); });
  assert.deepEqual([holds, (expired.body as { state: string }).state], [[15_000], "running"]);
  // Cycle ends first: the same call returns the finished state without waiting for the hold.
  const pending = call('{"action":"status","wait":true}', () => new Promise<void>(resolve => { release = resolve; }));
  await h.finish({ reason: "idle", cycles: 1 });
  assert.equal(((await pending).body as { state: string }).state, "idle");
  release();
  // Nothing running, or no wait asked: answers immediately and never holds.
  await call('{"action":"status","wait":true}', async () => { throw Error("must not hold"); });
  await h.wake.request("office"); await h.flush();
  await call('{"action":"status"}', async () => { throw Error("must not hold"); });
});

test("only the exact POST without a query skips the session gate", () => {
  const request = (method: string, originalUrl: string, query: Record<string, string> = {}) => ({ method, originalUrl, query, path: originalUrl.split("?")[0], baseUrl: "" }) as never;
  assert.equal(isPublicApiRequest(request("POST", "/api/integrations/office/wake")), true);
  assert.equal(isPublicApiRequest(request("GET", "/api/integrations/office/wake")), false);
  assert.equal(isPublicApiRequest(request("POST", "/api/integrations/office/wake?x=1", { x: "1" })), false);
  assert.equal(isPublicApiRequest(request("POST", "/api/integrations/office/wake/extra")), false);
});

test("the executor gets the workflow's variables and nothing else from the web process", () => {
  const { env, missing } = buildOfficeChildEnv({
    PATH: "/bin", SESSION_SECRET: "web-only", DATABASE_URL: "postgres://pooled", OPENAI_API_KEY: "web-key",
    OFFICE_DATABASE_URL: "postgres://direct", OFFICE_OWNER_ID: "owner", OFFICE_OPENAI_API_KEY: "office-key",
    OFFICE_GITHUB_TOKEN: "gh", OFFICE_WORKER_CLOUD_ENABLED: "true", OFFICE_WEB_REVISION: "abc", OFFICE_RUN_MAX_MINUTES: "7",
    OFFICE_WAKE_SECRET: SECRET, OFFICE_WORKER_ENABLED: "false",
  });
  assert.deepEqual(missing, []);
  assert.deepEqual(env, {
    NODE_ENV: "production", PATH: "/bin", DATABASE_URL: "postgres://direct", DEFAULT_USER_ID: "owner", OPENAI_API_KEY: "office-key",
    GITHUB_TOKEN: "gh", OFFICE_WORKER_CLOUD_ENABLED: "true", OFFICE_RUN_MAX_MINUTES: "7", OFFICE_EXPECTED_WEB_REVISION: "abc", OFFICE_SELF_HEAL_ENABLED: "true",
  });
  assert.deepEqual(buildOfficeChildEnv({ DATABASE_URL: "postgres://pooled", OPENAI_API_KEY: "web-key" }).missing,
    ["OFFICE_DATABASE_URL", "OFFICE_OWNER_ID", "OFFICE_OPENAI_API_KEY"]);
  assert.equal(buildOfficeChildEnv({ OFFICE_SELF_HEAL_ENABLED: "false" }).env.OFFICE_SELF_HEAL_ENABLED, "false");
});

test("executor output is reduced to its result line or a static failure code", () => {
  assert.deepEqual(parseOfficeResult('noise\n{"reason":"deadline","cycles":17}\n'), { reason: "deadline", cycles: 17 });
  assert.deepEqual(parseOfficeResult('{"reason":"paused","cycles":0}'), { reason: "paused", cycles: 0 });
  assert.equal(parseOfficeResult('{"reason":"postgres://secret"}\nplain'), undefined);
  assert.equal(parseOfficeFailureCode("Office one-shot unavailable; no automatic replay. code=CODE_28P01"), "CODE_28P01");
  assert.equal(parseOfficeFailureCode("password=hunter2"), undefined);
});

function fakeChild() {
  const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: (signal: string) => boolean; signals: string[] };
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.signals = [];
  child.kill = signal => { child.signals.push(signal); return true; };
  return child;
}
const CHILD_ENV = { OFFICE_DATABASE_URL: "postgres://direct", OFFICE_OWNER_ID: "owner", OFFICE_OPENAI_API_KEY: "k" };

test("the child run derives credit first, resolves with the result, fails closed and stops on abort", async () => {
  const fs = await import("node:fs");
  const neverAborted = new AbortController().signal;
  await assert.rejects(runOfficeChild({ env: CHILD_ENV, exists: () => false }, neverAborted), /OFFICE_WAKE_ENTRY_MISSING/);
  await assert.rejects(runOfficeChild({ env: {}, exists: () => true }, neverAborted), /OFFICE_WAKE_MISSING_OFFICE_DATABASE_URL/);

  // Each spawn hands back a fresh fake child; `script` decides how that child ends.
  type Call = { args: string[]; env: Record<string, string> };
  const scripted = (script: (call: Call, child: ReturnType<typeof fakeChild>, index: number) => void) => {
    const calls: Call[] = []; const children: ReturnType<typeof fakeChild>[] = [];
    const spawn = ((_: string, args: string[], options: { env: Record<string, string> }) => {
      const child = fakeChild(), call = { args, env: { ...options.env } };
      calls.push(call); children.push(child);
      setImmediate(() => script(call, child, calls.length - 1));
      return child;
    }) as never;
    return { spawn, calls, children };
  };

  // Ledger-derived credit file wins; the executor receives its path; the private folder is removed afterwards.
  const derived = scripted((call, child, index) => {
    if (index === 0) { fs.writeFileSync(call.args[1].replace("--out=", ""), "{}"); child.emit("close", 0, null); }
    else { child.stdout.emit("data", '{"reason":"idle","cycles":2}\n'); child.emit("close", 0, null); }
  });
  assert.deepEqual(await runOfficeChild({ env: { ...CHILD_ENV, OPENAI_API_KEY: "web" }, exists: () => true, spawn: derived.spawn, cwd: "/app" }, neverAborted), { reason: "idle", cycles: 2 });
  assert.equal(derived.calls[0].args[0], "/app/dist/shared-credit-config-from-db.cjs");
  assert.deepEqual(Object.keys(derived.calls[0].env).filter(key => /KEY|TOKEN/.test(key)), []);
  assert.equal(derived.calls[0].env.OFFICE_SHARED_CREDIT_SCOPE, "openai-2026-11-19");
  assert.deepEqual(derived.calls[1].args, ["/app/dist/office-worker-once.cjs"]);
  const creditFile = derived.calls[1].env.OPENAI_SHARED_CREDIT_CONFIG;
  assert.match(creditFile, /shared-credit\.json$/);
  assert.equal(fs.existsSync(creditFile), false);

  // Ledger unavailable: the JSON fallback is used; without either, no credit file is passed.
  const fallback = scripted((call, child, index) => {
    if (index === 0) return void child.emit("close", 1, null);
    child.stdout.emit("data", `{"reason":"${fs.readFileSync(call.env.OPENAI_SHARED_CREDIT_CONFIG, "utf8") === '{"grant":{}}' ? "idle" : "deadline"}"}\n`); child.emit("close", 0, null);
  });
  assert.deepEqual(await runOfficeChild({ env: { ...CHILD_ENV, OPENAI_SHARED_CREDIT_CONFIG_JSON: '{"grant":{}}' }, exists: () => true, spawn: fallback.spawn }, neverAborted), { reason: "idle" });
  const none = scripted((_call, child, index) => {
    if (index === 0) return void child.emit("close", 1, null);
    child.stderr.emit("data", "Office one-shot unavailable; no automatic replay. code=CODE_28P01\n"); child.emit("close", 1, null);
  });
  await assert.rejects(runOfficeChild({ env: CHILD_ENV, exists: () => true, spawn: none.spawn }, neverAborted), /^Error: CODE_28P01$/);
  assert.equal(none.calls[1].env.OPENAI_SHARED_CREDIT_CONFIG, undefined);
  await assert.rejects(runOfficeChild({ env: { ...CHILD_ENV, OPENAI_SHARED_CREDIT_CONFIG_JSON: "not json" }, exists: () => true, spawn: none.spawn }, neverAborted), /OFFICE_WAKE_SHARED_CREDIT_CONFIG_INVALID/);

  // A non-zero exit that still printed a result is never reported as a clean cycle.
  const unconfirmed = scripted((_call, child, index) => {
    if (index === 0) return void child.emit("close", 1, null);
    child.stdout.emit("data", '{"reason":"unconfirmed","cycles":4}\n'); child.emit("close", 1, null);
  });
  assert.deepEqual(await runOfficeChild({ env: CHILD_ENV, exists: () => true, spawn: unconfirmed.spawn }, neverAborted), { reason: "unconfirmed", cycles: 4 });

  // Abort during the executor: SIGTERM, then SIGKILL after the grace period.
  const controller = new AbortController();
  const stuck = scripted((_call, child, index) => { if (index === 0) child.emit("close", 1, null); else controller.abort(); });
  const aborted = runOfficeChild({ env: CHILD_ENV, exists: () => true, spawn: stuck.spawn, killAfterMs: 5 }, controller.signal);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.deepEqual(stuck.children[1].signals, ["SIGTERM", "SIGKILL"]);
  stuck.children[1].emit("close", null, "SIGKILL");
  await assert.rejects(aborted, /OFFICE_WAKE_CHILD_TIMED_OUT/);
});
