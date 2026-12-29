import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { createSoftwareFactoryOperatorRuntime } from "../server/software-factory-asistente-runtime";
import { readReplitFactoryDemand, replitRunnerConfigured } from "../server/software-factory-demand";
import { notifyFactoryOrderSaved } from "../server/software-factory-loop";
import { createSoftwareFactorySchemaSql, createSoftwareFactoryStore, REPLIT_WORKER_PREFIX } from "../server/software-factory-store";
import { OFFICE_UI_STATIC_EXCLUSIONS as SERVER_EXCLUSIONS } from "../server/software-factory-office-ui-evidence";
import { OFFICE_UI_HARNESS_FILES, OFFICE_UI_STATIC_EXCLUSIONS } from "../script/software-factory-ui-static.mjs";
import type { CompanyOrder } from "../shared/agent-company";

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };

test("no isolated runner: the operator turns itself off once and never checks again", async () => {
  let checks = 0, prepares = 0;
  const runtime = createSoftwareFactoryOperatorRuntime({ enabled: true, production: true, pollMs: 1,
    demand: async () => { checks++; return { kind: "off", code: "FACTORY_OPERATOR_GITHUB_LANE_ONLY" }; },
    prepare: async () => { prepares++; return {}; }, run: async () => "idle" });
  await runtime.start(); await flush();
  notifyFactoryOrderSaved(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(checks, 1); assert.equal(prepares, 0);
  assert.equal(runtime.getStatus().state, "disabled"); assert.equal(runtime.getStatus().code, "FACTORY_OPERATOR_GITHUB_LANE_ONLY");
});

test("on demand: waits without preparing, wakes on a saved order, runs, and goes back to standby", async t => {
  let work = false, prepares = 0, runs = 0;
  const runtime = createSoftwareFactoryOperatorRuntime({ enabled: true, production: true,
    demand: async () => work ? { kind: "work" } : { kind: "none", code: "FACTORY_OPERATOR_WAITING_FOR_ORDER" },
    prepare: async () => { prepares++; return {}; }, run: async () => { runs++; work = false; return "idle"; } });
  t.after(() => runtime.stop());
  await runtime.start(); await flush();
  assert.equal(prepares, 0); assert.equal(runtime.getStatus().state, "standby");
  work = true; notifyFactoryOrderSaved(); await flush();
  assert.equal(prepares, 1); assert.equal(runs, 1); assert.equal(runtime.getStatus().state, "standby");
  notifyFactoryOrderSaved(); await flush();
  assert.equal(prepares, 1);
});

test("on demand: a failed preflight is visible and retried on the next check; an unconfirmed run is not", async t => {
  let fail = true, runs = 0;
  const runtime = createSoftwareFactoryOperatorRuntime({ enabled: true, production: true,
    demand: async () => ({ kind: "work" }),
    prepare: async () => { if (fail) throw Error("ISOLATED_IMAGE_UNAVAILABLE"); return {}; }, run: async () => { runs++; return "stopped"; } });
  t.after(() => runtime.stop());
  await runtime.start(); await flush();
  assert.deepEqual([runtime.getStatus().state, runtime.getStatus().code, runs], ["blocked", "ISOLATED_IMAGE_UNAVAILABLE", 0]);
  fail = false; notifyFactoryOrderSaved(); await flush();
  assert.deepEqual([runtime.getStatus().code, runs], ["FACTORY_OPERATOR_REQUIRES_RECONCILIATION", 1]);
  notifyFactoryOrderSaved(); await flush();
  assert.equal(runs, 1);
});

test("an isolated runner means a paired relay or a local Docker CLI", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "factory-path-")); t.after(() => rm(directory, { recursive: true, force: true }));
  assert.equal(await replitRunnerConfigured({ PATH: directory }), false);
  assert.equal(await replitRunnerConfigured({ PATH: directory, SOFTWARE_FACTORY_DOCKER_ORIGIN: "https://x.replit.dev" }), false);
  assert.equal(await replitRunnerConfigured({ PATH: "", SOFTWARE_FACTORY_DOCKER_ORIGIN: "https://x.replit.dev", SOFTWARE_FACTORY_DOCKER_PAIRING_KEY: "k" }), true);
  await writeFile(path.join(directory, "docker"), ""); await chmod(path.join(directory, "docker"), 0o755);
  assert.equal(await replitRunnerConfigured({ PATH: directory }), true);
});

test("demand: only a new eligible order counts, and only while the primary lane is silent", async () => {
  const env = { SOFTWARE_FACTORY_ENABLED: "true", DEFAULT_USER_ID: "owner", SOFTWARE_FACTORY_AUTOSTART_SINCE: "2026-12-14T04:05:01Z", REPL_ID: "x" };
  const order = (id: string, extra: Partial<CompanyOrder> = {}): CompanyOrder => ({ id, text: "Fix the login error", createdAt: "2026-12-20T00:00:00Z", assignees: [{ agentId: "code", status: "en_curso", note: "" }], ...extra });
  const read = (orders: CompanyOrder[], lane = { primarySilent: true, claimable: false }, admitted = false, paused = false) => readReplitFactoryDemand({ env, readOrders: async () => orders,
    store: { status: async () => ({ configured: true, paused }), replitLane: async () => lane, getByKey: async () => admitted ? {} : undefined } as any });
  assert.deepEqual(await read([order("new")]), { kind: "work" });
  const none = { kind: "none", code: "FACTORY_OPERATOR_WAITING_FOR_ORDER" };
  assert.deepEqual(await read([]), none);
  assert.deepEqual(await read([order("done", { doneAt: "2026-12-21T00:00:00Z" }), order("old", { createdAt: "2026-12-01T00:00:00Z" }), order("report", { text: "Prepara el informe del CEO" })]), none);
  assert.deepEqual(await read([order("seen")], undefined, true), none);
  assert.deepEqual(await read([order("new")], { primarySilent: false, claimable: false }), { kind: "none", code: "FACTORY_OPERATOR_GITHUB_LANE_PRIMARY" });
  assert.deepEqual(await read([], { primarySilent: false, claimable: true }), { kind: "work" }); // Finishes its own chain.
  assert.deepEqual(await read([order("new")], undefined, false, true), { kind: "none", code: "FACTORY_OPERATOR_FACTORY_PAUSED" });
});

test("the GitHub lane's UI harness keeps the digest pinned in its private configuration", async () => {
  const rows = await Promise.all(OFFICE_UI_HARNESS_FILES.map(async (file: string) => [file, createHash("sha256").update(await readFile(file)).digest("hex")]));
  assert.equal(createHash("sha256").update(JSON.stringify(rows)).digest("hex"), "1e3a6a2b4b9a023fa5c56bcc11a793f6f9800481ebcdd04f459533744e02fd7c",
    "A harness file changed: ui.harnessSha256 in SOFTWARE_FACTORY_OPERATOR_CONFIG_JSON must be refreshed together with this value.");
  assert.deepEqual(SERVER_EXCLUSIONS, OFFICE_UI_STATIC_EXCLUSIONS);
});

const exec = promisify(execFile), bin = process.env.FACTORY_TEST_POSTGRES_BIN || "/opt/homebrew/opt/postgresql@16/bin";
test("one shared queue, real PostgreSQL: GitHub owns new orders and a chain never changes lane", { timeout: 60000 }, async t => {
  try { await access(path.join(bin, "initdb")); } catch { t.skip("PostgreSQL fixture tools unavailable"); return; }
  const root = await mkdtemp(path.join(os.tmpdir(), "factory-lane-pg-")), data = path.join(root, "data"), env = { PATH: `${bin}:/usr/bin:/bin`, LANG: "C", LC_ALL: "C" };
  let pool: Pool | undefined;
  t.after(async () => { await pool?.end(); await exec(path.join(bin, "pg_ctl"), ["-D", data, "-m", "immediate", "stop"], { env }).catch(() => {}); await rm(root, { recursive: true, force: true }); });
  await exec(path.join(bin, "initdb"), ["-D", data, "-U", "fixture", "--auth=trust", "--no-locale", "--encoding=UTF8"], { env });
  await exec(path.join(bin, "pg_ctl"), ["-D", data, "-l", path.join(root, "log"), "-o", `-F -h '' -k '${root}' -p 55448`, "-w", "start"], { env });
  pool = new Pool({ host: root, port: 55448, user: "fixture", database: "postgres" }); await pool.query(createSoftwareFactorySchemaSql());
  const store = createSoftwareFactoryStore(pool as any), owner = "owner", replit = `${REPLIT_WORKER_PREFIX}1`, github = "factory-github-1";
  const reset = async (primaryHoursAgo?: number) => {
    await pool!.query("TRUNCATE software_factory_jobs,software_factory_budget,software_factory_controls,software_factory_workers");
    await store.initializeMonth(owner, new Date().toISOString().slice(0, 7), 0); await store.setPaused(owner, false);
    if (primaryHoursAgo !== undefined) { await store.heartbeat(github); await pool!.query("UPDATE software_factory_workers SET last_seen_at=now()-make_interval(hours=>$1)", [primaryHoursAgo]); }
    await store.enqueue(owner, { key: `root-${randomUUID()}`, projectId: "p", kind: "discover", reservedCents: 10, payload: {} });
  };
  const finish = async (job: any) => assert.equal(await store.complete(job, { status: "completed", costCents: 0 }, { key: `${job.id}.next`, projectId: "p", kind: "build", reservedCents: 10, payload: { previousJobId: job.id } }), true);
  for (const hours of [undefined, 1]) { // Never seen, or seen recently: GitHub keeps the order.
    await reset(hours);
    assert.deepEqual(await store.replitLane(owner), { primarySilent: false, claimable: false });
    assert.equal(await store.claim(replit), undefined);
    const job = await store.claim(github); assert.equal(job?.kind, "discover"); await finish(job);
    // GitHub goes silent mid-chain: Replit still cannot continue work it has no evidence for.
    await pool.query("UPDATE software_factory_workers SET last_seen_at=now()-interval '9 hours'");
    assert.equal(await store.claim(replit), undefined); assert.equal((await store.claim(github))?.kind, "build");
  }
  await reset(7);
  assert.deepEqual(await store.replitLane(owner), { primarySilent: true, claimable: true });
  const both = await Promise.all([store.claim(replit), store.claim(replit + "b"), store.claim(github)]);
  assert.equal(both.filter(Boolean).length, 1); // The queue lock grants one claim, whoever wins.
  await reset(7);
  const taken = await store.claim(replit); assert.equal(taken?.kind, "discover"); await finish(taken);
  await store.heartbeat(github); // GitHub is back: it leaves this chain to the lane that began it.
  assert.equal(await store.claim(github), undefined);
  assert.deepEqual(await store.replitLane(owner), { primarySilent: false, claimable: true });
  assert.equal((await store.claim(replit))?.kind, "build");
});
