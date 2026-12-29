import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { METRICOOL_DISABLED } from "../shared/metricool-offline.mjs";

const sync = "sync-metricool-source-readiness";
const accounts = "account-permission-readiness";
const ops = "operational-readiness";
const root = "/fixture/clippers_workspace/";
const queue = root + "scheduled/metricool-execution-queue";
const historical = {
  status: "approval_required", publishMode: "approval_required", realPublishEnabled: false,
  items: [{ id: "preserve", status: "queued_for_approval", unknown: "keep" }],
  totals: { queuedForApproval: 1, readyToSend: 0 },
  sourceReadiness: {
    status: "ready", totals: { rightsReadyAssets: 8 },
    categories: ["sports", "memes"].map(category => ({ category, connectedNetworks: ["tiktok"], rightsReadyAssets: 4 })),
  },
};

// Execute the real CLI bodies. Imports, process, files, sockets and children are simulated.
async function fixture(raw, auditExit = 0) {
  assert.equal(METRICOOL_DISABLED, true);
  const files = new Map([[queue+".md", "notes"], [queue+".csv", "csv"]]);
  if (raw !== undefined) files.set(queue+".json", raw);
  for (const [id, notes] of [["sports-daily", "Metricool live sync detected this profile"], ["meme-radar", "Owner verified directly"]]) {
    files.set(root+"account-evidence/"+id+"-tiktok.json", JSON.stringify({ status: "verified", notes }));
  }
  const outputs = {};
  const calls = [];
  const writes = [];
  const get = async file => {
    if (!files.has(file)) throw Object.assign(new Error("absent"), {code: "ENOENT"});
    return files.get(file);
  };
  const spawn = (_, argv) => {
    calls.push(Array.from(argv));
    const child = new EventEmitter();
    child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
    child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
    queueMicrotask(() => {
      const rights = argv[0] === "script/clippers-record-owned-source-rights.mjs";
      child.stdout.emit("data", JSON.stringify(rights
        ? { rightsReady: 3, byCategory: { sports: { rightsReady: 3 } }, registrationPending: 1, evidenceProblems: 0 }
        : outputs[accounts]));
      child.emit("close", rights ? auditExit : 0);
    });
    return child;
  };
  async function run(name) {
    const source = await readFile(new URL("../script/clippers-"+name+".mjs", import.meta.url), "utf8");
    const body = source.replace(/^import .*;$/gm, "").split("\nmain().catch(")[0];
    assert.ok(body.length < source.length && source.includes("\nmain().catch("));
    await vm.runInNewContext(body+"\nmain()", {
      path: path.posix, METRICOOL_DISABLED, spawn, setTimeout, clearTimeout,
      mkdir: async () => {}, readFile: get, access: get,
      writeFile: async (file, data) => { writes.push(file); files.set(file, data); },
      process: { cwd: () => "/fixture", execPath: "mock" },
      console: { log: raw => { outputs[name] = JSON.parse(raw); } },
      net: { createConnection() {
        const socket = Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} });
        queueMicrotask(() => socket.emit("timeout"));
        return socket;
      } },
    });
    return outputs[name];
  }
  return { files, writes, calls, run };
}

test("disabled sync reports local dry-run only and never changes queue artifacts", async () => {
  for (const data of [historical, {...historical, items: { futureFormat: true }}]) {
    const ctx = await fixture(JSON.stringify(data));
    const prior = [...ctx.files];
    const result = await ctx.run(sync);
    assert.equal(result.reason, "METRICOOL_DISABLED");
    assert.equal(result.localOwnedSourceTotals.total, 3);
    assert.equal(result.registrationPending, 1);
    assert.equal(result.connectedRightsReadyAssets, 0);
    assert.deepEqual(ctx.calls, [["script/clippers-record-owned-source-rights.mjs", "--dry-run"]]);
    assert.deepEqual(ctx.writes, []);
    assert.deepEqual([...ctx.files], prior);
  }
});

test("missing queue blocks with no rights claim and rejected audit cannot trigger writes", async () => {
  const absent = await fixture();
  const report = await absent.run(sync);
  assert.equal(report.status, "blocked");
  assert.equal(report.reason, "QUEUE_MISSING");
  assert.equal(report.localOwnedSourceTotals, undefined);
  assert.deepEqual(absent.calls, []);
  assert.deepEqual(absent.writes, []);
  for (const raw of ["{", JSON.stringify({...historical, realPublishEnabled:true})]) {
    const ctx = await fixture(raw, 1);
    await assert.rejects(ctx.run(sync), /Rights audit failed/);
    assert.deepEqual(ctx.writes, []);
  }
});

test("historical queue and provider-only proof cannot verify a blocked lane", async () => {
  for (const unsafe of [false, true]) {
    const ctx = await fixture(JSON.stringify({...historical, realPublishEnabled:unsafe}));
    const result = await ctx.run(accounts);
    assert.equal(result.status, "blocked");
    assert.equal(result.verifiedAccounts, 1);
    const summary = JSON.parse(ctx.files.get(root+"account-permission-readiness.json"));
    assert.equal(summary.accountRows.find(r => r.accountId === "meme-radar" && r.platform === "tiktok").accountStatus, "verified");
    assert.ok(summary.accountRows.every(r => !r.readyForMetricoolApproval && !r.metricoolConnected && !r.metricoolConnectedNetworks.length));
    assert.equal(summary.sourceReadiness.guardSafe, false);
    if (unsafe) assert.ok(summary.sourceReadiness.blockers.some(b => b.includes("realPublishEnabled")));
    assert.equal((await ctx.run(ops)).metricoolMvpReady, false);
    const report = JSON.parse(ctx.files.get(root+"reports/clippers-operational-readiness.json"));
    assert.deepEqual(report.metricool.lanes, []);
    assert.equal(report.mvp.approvalQueueReady, false);
    assert.equal(report.sources.sourceReadinessReady, false);
    assert.equal(report.sources.connectedRightsReadyAssets, 0);
    assert.ok(report.blockers.includes("METRICOOL_DISABLED"));
    if (unsafe) assert.ok(report.blockers.some(b => b.includes("realPublishEnabled")));
    assert.deepEqual(ctx.calls, [["script/clippers-account-permission-readiness.mjs"]]);
    assert.ok(ctx.writes.every(file => !file.startsWith(queue)));
  }
});
