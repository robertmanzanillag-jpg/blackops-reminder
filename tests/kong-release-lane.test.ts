import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import express from "express";
import test from "node:test";
import { KONG_LEGACY_REPAIR_BRANCH, kongReleaseBranch, kongRepairBranch, kongRepairBranchOrNull } from "../server/kong-release-lane";
import { registerKongRepairRoutes } from "../server/kong-repair-routes";
import { canonicalRepairJson, createKongRepairBridge, KONG_REPAIR_REPOSITORY, repairKey, type RepairProof } from "../server/kong-repair-bridge";
import { createKongImprovementScouts, kongProductionBranch } from "../server/kong-improvement-scouts";
// @ts-expect-error plain JS worker without types
import { repairBaseBranch } from "../script/kong-repair-subscription-worker.mjs";

test("one validated release branch; off keeps the old lane and missing or invalid stops", () => {
  assert.equal(kongRepairBranch({}), KONG_LEGACY_REPAIR_BRANCH);
  assert.equal(kongRepairBranch({ KONG_RELEASE_BRANCH: "release/x" }), KONG_LEGACY_REPAIR_BRANCH, "flag off = unchanged");
  assert.equal(kongRepairBranch({ KONG_REPAIR_LANE_V2: "true", KONG_RELEASE_BRANCH: "replit/kong-live-20261217" }), "replit/kong-live-20261217");
  for (const value of [undefined, "", " ", "../main", "a..b", "a//b", "/a", "a/", "a b", "x.lock", "a/.b", "refs heads"]) {
    const env = { KONG_REPAIR_LANE_V2: "true", KONG_RELEASE_BRANCH: value };
    assert.equal(kongReleaseBranch(env), null); assert.throws(() => kongRepairBranch(env), /KONG_RELEASE_BRANCH_REQUIRED/);
    assert.equal(repairBaseBranch(env), null); assert.equal(kongProductionBranch(env), "");
  }
  for (const env of [{}, { KONG_REPAIR_LANE_V2: "true", KONG_RELEASE_BRANCH: "release/x" }]) assert.equal(repairBaseBranch(env), kongRepairBranchOrNull(env), "the standalone worker follows the same rule");
});

const NOW = Date.parse("2026-12-30T12:00:00Z"), hash = (value: string) => createHash("sha256").update(value).digest("hex");
function lane(releaseBranch: string | null | undefined, store = { raw: null as string | null }) {
  let now = NOW, issue = 100; const owners = new Set<string>(); let proof: Partial<RepairProof> = {};
  const bridge = createKongRepairBridge({ owner: "o", now: () => now, readPaidState: async () => "unavailable",
    store: { read: async () => store.raw, transact: async (_owner, change) => (store.raw = await change(store.raw)) },
    createHandoff: async () => ({ repository: KONG_REPAIR_REPOSITORY, issueUrl: `https://github.com/${KONG_REPAIR_REPOSITORY}/issues/${issue++}` }),
    readProof: async () => ({ repository: KONG_REPAIR_REPOSITORY, headSha: "a".repeat(40), mergeSha: "b".repeat(40), merged: false, maker: "m", checker: "c", checkerHeadSha: "a".repeat(40), checksPassed: true, appQaPassed: false, deployedSha: null, deploymentReady: true, regressionPassed: false, observedAt: now, ...proof }),
    ...(releaseBranch === undefined ? {} : { lane: { releaseBranch, awaitingOwner: async entry => owners.has(entry.key) } }) });
  const add = async (name: string) => {
    const payload = { company: "kong" as const, repository: KONG_REPAIR_REPOSITORY, sourceTaskId: name, errorId: name, fingerprint: hash(name), generation: 1, summary: name, reportedAt: new Date(now).toISOString(),
      evidence: { errorClass: "TypeError", message: "x is undefined", locations: [{ filePath: "shared/math.ts", lineNumber: 1 }] } }, key = repairKey(payload);
    await bridge.receive({ schemaVersion: "1", eventType: "software_repair_request", eventId: randomUUID(), correlationId: name, taskId: name, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 60_000).toISOString(), nonce: randomUUID(), idempotencyKey: key, payload });
    return key;
  };
  return { bridge, store, owners, add, nextDay: () => { now += 86_400_000; }, setProof: (value: Partial<RepairProof>) => { proof = value; }, issues: () => issue - 100 };
}

test("without a valid release branch nothing is handed off", async () => {
  const f = lane(null), key = await f.add("one").catch(error => { assert.match(String(error), /KONG_RELEASE_BRANCH_REQUIRED/); return "refused"; });
  const before = f.store.raw;
  assert.equal(key, "refused"); assert.equal(before, null); assert.equal(f.issues(), 0);
});

test("work handed off on the old branch is superseded, frees its place and is never replayed", async () => {
  const old = lane(undefined), keys = [await old.add("a"), await old.add("b"), await old.add("c")];
  for (const key of keys) assert.equal((await old.bridge.dispatch(key)).status, "handoff_created");
  const v2 = lane("release/x", old.store); v2.nextDay();
  const fresh = await v2.add("d"); assert.equal((await v2.bridge.dispatch(fresh)).status, "handoff_created");
  const entries = (await v2.bridge.view()).entries;
  assert.deepEqual(entries.map(entry => entry.status), ["superseded_old_branch", "superseded_old_branch", "superseded_old_branch", "handoff_created"]);
  assert.equal(entries[3].baseBranch, "release/x");
  const before = v2.issues(); for (const key of keys) assert.equal((await v2.bridge.dispatch(key)).status, "superseded_old_branch"); assert.equal(v2.issues(), before);
  await assert.rejects(v2.bridge.check(keys[0], 5), /NOT_ELIGIBLE/);
});

test("waiting for the owner does not hold one of the three places; with the flag off it still does", async () => {
  for (const enabled of [true, false]) {
    const f = lane(enabled ? "release/x" : undefined), keys = [await f.add("a"), await f.add("b"), await f.add("c")];
    for (const key of keys) await f.bridge.dispatch(key);
    f.nextDay(); const next = await f.add("d");
    assert.equal((await f.bridge.dispatch(next)).status, "blocked_handoff_capacity", "three really open repairs still stop a fourth");
    f.setProof({ merged: true }); const merged = await f.bridge.check(keys[0], 11);
    assert.equal(merged.status, enabled ? "awaiting_deployment" : "awaiting_qareview");
    assert.equal((await f.bridge.dispatch(next)).status, enabled ? "handoff_created" : "blocked_handoff_capacity");
    if (!enabled) continue;
    f.setProof({}); assert.equal((await f.bridge.check(keys[1], 12)).status, "awaiting_qareview");
    f.nextDay(); const last = await f.add("e"); assert.equal((await f.bridge.dispatch(last)).status, "blocked_handoff_capacity");
    f.owners.add(keys[1]); assert.equal((await f.bridge.dispatch(last)).status, "handoff_created", "reviewed and waiting for Robert's approval");
  }
});

test("improvement scouts stop instead of using an old default branch", async () => {
  let raw: string | null = null, issues = 0;
  const scouts = createKongImprovementScouts({ owner: "o", now: () => NOW, env: { KONG_IMPROVEMENT_SCOUTS_ENABLED: "true", KONG_REPAIR_LANE_V2: "true" }, store: { read: async () => raw, transact: async (_key: string, change: (raw: string | null) => Promise<string>) => (raw = await change(raw)) },
    github: { createIssue: async () => { issues++; return { number: 1, url: "x" }; }, findPullByBranch: async () => null, listMirrorRuns: async () => [] },
    readInputs: async () => ({ agents: [{ id: "a", name: "A", blocker: "Falla el importador" }], cities: [], repairs: [], lessons: [] }), mirrorStatusFor: async () => null });
  assert.deepEqual(await scouts.run(), { ran: false, reason: "release_branch_required" }); assert.equal(issues, 0);
});

test("4. without a branch every write is refused before the journal or GitHub is touched", async () => {
  const seeded = lane(undefined), key = await seeded.add("a"); await seeded.bridge.dispatch(key);
  const before = seeded.store.raw, touched: string[] = [], now = () => NOW;
  const stopped = createKongRepairBridge({ owner: "o", now, readPaidState: async () => "unavailable", lane: { releaseBranch: null },
    store: { read: async () => seeded.store.raw, transact: async (_owner, change) => { touched.push("journal"); return seeded.store.raw = await change(seeded.store.raw); } },
    createHandoff: async () => { touched.push("issue"); throw Error("no"); }, readProof: async () => { touched.push("proof"); throw Error("no"); }, readGithubMaker: async () => { touched.push("maker"); return { claimed: true, ref: "x" }; }, prepareCloseHandoff: async () => { touched.push("close"); throw Error("no"); } });
  const claim = { schemaVersion: "1", eventType: "software_repair_worker_claim", eventId: "e", correlationId: "w", taskId: "w", issuedAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + 1000).toISOString(), nonce: "n".repeat(16), idempotencyKey: "i", payload: { workerId: "w" } } as const;
  for (const act of [() => stopped.dispatch(key), () => stopped.sync(key, true), () => stopped.check(key, 5), () => stopped.worker(claim), () => stopped.reconcileClosure(key)]) await assert.rejects(act(), /KONG_RELEASE_BRANCH_REQUIRED/);
  assert.deepEqual(touched, []); assert.equal(seeded.store.raw, before); assert.equal((await stopped.view()).entries.length, 1);
});

test("4b. the worker route refuses a claim before asking the bridge", async () => {
  const names = ["KONG_REPAIR_MAKER_ENABLED", "KONG_REPAIR_WORKER_IDS", "KONG_REPAIR_LANE_V2", "KONG_RELEASE_BRANCH"], saved = names.map(name => process.env[name]); let claims = 0;
  Object.assign(process.env, { KONG_REPAIR_MAKER_ENABLED: "true", KONG_REPAIR_WORKER_IDS: "w", KONG_REPAIR_LANE_V2: "true" }); delete process.env.KONG_RELEASE_BRANCH;
  const app = express(), secret = "synthetic-only-signing-secret-123456789"; app.use(express.json({ verify: (req, _res, raw) => { (req as unknown as { rawBody: Buffer }).rawBody = raw; } }));
  registerKongRepairRoutes(app, { resolve: async () => ({ worker: async () => { claims++; return null; } }) as never, signingSecret: () => secret, now: () => NOW });
  const server = app.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve));
  try {
    const body = canonicalRepairJson({ schemaVersion: "1", eventType: "software_repair_worker_claim", eventId: "e", correlationId: "w", taskId: "w", issuedAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + 60_000).toISOString(), nonce: "n".repeat(16), idempotencyKey: "i", payload: { workerId: "w" } });
    const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/integrations/kong/software-repairs/worker`, { method: "POST", body, headers: { "content-type": "application/json", "x-kong-signature": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` } });
    assert.equal(response.status, 503); assert.equal((await response.json()).code, "KONG_RELEASE_BRANCH_REQUIRED"); assert.equal(claims, 0);
  } finally { server.close(); names.forEach((name, index) => { if (saved[index] === undefined) delete process.env[name]; else process.env[name] = saved[index]; }); }
});

test("5. a merged repair already published goes back to verification, not to 'publish'", async () => {
  const f = lane("release/x"), key = await f.add("a"); await f.bridge.dispatch(key);
  f.setProof({ merged: true, deployedSha: "b".repeat(40) }); assert.equal((await f.bridge.check(key, 5)).status, "awaiting_qareview");
});

test("with the flag off the journal stays readable by the previous version", async () => {
  const f = lane(undefined), key = await f.add("a"); await f.bridge.dispatch(key); assert.doesNotMatch(f.store.raw!, /baseBranch|superseded_old_branch/);
});
