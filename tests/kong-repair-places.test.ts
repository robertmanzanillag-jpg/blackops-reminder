import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { createKongRepairBridge, KONG_REPAIR_REPOSITORY, repairKey } from "../server/kong-repair-bridge";
import { repairPullIsOver, type RepairPullReads } from "../server/kong-repair-places";
// @ts-expect-error plain JS worker without types
import { validatedEvidence } from "../script/kong-repair-subscription-worker.mjs";

const NOW = Date.parse("2026-12-30T12:00:00Z"), DAY = 86_400_000;
type Maker = "maker_failed" | "maker_unknown" | "pr";
function fixture(maker: Maker, lane: boolean, over: () => Promise<boolean> = async () => false) {
  let now = NOW, issues = 0, asked = 0, raw: string | null = null, name = 0;
  const bridge = createKongRepairBridge({ owner: "o", now: () => now, readPaidState: async () => "unavailable", store: { read: async () => raw, transact: async (_key, change) => (raw = await change(raw)) },
    createHandoff: async () => ({ repository: KONG_REPAIR_REPOSITORY, issueUrl: `https://github.com/${KONG_REPAIR_REPOSITORY}/issues/${++issues}` }),
    readGithubMaker: async () => maker === "pr" ? { claimed: true, ref: "claim", prNumber: 5 } : { claimed: true, ref: "claim", state: maker }, pullIsOver: async () => { asked++; return over(); },
    readProof: async () => ({ repository: KONG_REPAIR_REPOSITORY, headSha: "a".repeat(40), mergeSha: "b".repeat(40), merged: true, maker: "m", checker: "c", checkerHeadSha: "a".repeat(40), checksPassed: true, appQaPassed: false, deployedSha: "b".repeat(40), deploymentReady: true, regressionPassed: false, observedAt: now }),
    ...(lane ? { lane: { releaseBranch: "release/x", awaitingOwner: async () => false } } : {}) });
  const add = async (errorCode?: string) => {
    const id = `case-${++name}`, payload = { company: "kong" as const, repository: KONG_REPAIR_REPOSITORY, sourceTaskId: id, errorId: id, fingerprint: createHash("sha256").update(id).digest("hex"), generation: 1, summary: id, reportedAt: new Date(now).toISOString(),
      evidence: { errorClass: "Error", ...(errorCode ? { errorCode } : {}), message: "x is undefined", locations: [{ filePath: "shared/math.ts", lineNumber: 1 }] } }, key = repairKey(payload);
    await bridge.receive({ schemaVersion: "1", eventType: "software_repair_request", eventId: randomUUID(), correlationId: id, taskId: id, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 60_000).toISOString(), nonce: randomUUID(), idempotencyKey: key, payload });
    return key;
  };
  /** Three repairs that got as far as `maker` says. */
  const fill = async () => { const keys: string[] = []; for (let index = 0; index < 3; index++) { const key = await add(); await bridge.dispatch(key); await bridge.sync(key); keys.push(key); } return keys; };
  return { bridge, add, fill, later: (ms: number) => { now += ms; }, issues: () => issues, asked: () => asked };
}

test("three failed drafts free their places, keep their claim and are never retried; three a day still holds", async () => {
  for (const lane of [false, true]) {
    const f = fixture("maker_failed", lane), old = await f.fill(), next = await f.add();
    assert.equal((await f.bridge.dispatch(next)).status, "blocked_handoff_capacity", "three handoffs were already started today");
    f.later(DAY); assert.equal((await f.bridge.dispatch(next)).status, "handoff_created"); assert.equal(f.issues(), 4);
    for (const key of old) assert.equal((await f.bridge.dispatch(key)).status, "maker_failed"); assert.equal(f.issues(), 4);
    assert.ok((await f.bridge.view()).entries.slice(0, 3).every(entry => entry.status === "maker_failed" && entry.githubClaimRef === "claim" && entry.issueUrl));
  }
});

test("a published or discarded pull request frees its place without changing its record; an open, unreadable or uncertain one does not", async () => {
  for (const lane of [false, true]) {
    const f = fixture("pr", lane, async () => true); await f.fill(); f.later(DAY); const before = (await f.bridge.view()).entries, next = await f.add();
    assert.equal((await f.bridge.dispatch(next)).status, "handoff_created"); assert.deepEqual((await f.bridge.view()).entries.slice(0, 3), before.slice(0, 3)); assert.equal(before[0].status, "awaiting_qareview");
    for (const over of [async () => false, async () => { throw Error("github down"); }]) { const g = fixture("pr", lane, over); await g.fill(); g.later(DAY); assert.equal((await g.bridge.dispatch(await g.add())).status, "blocked_handoff_capacity"); }
    const unknown = fixture("maker_unknown", lane, async () => true); await unknown.fill(); unknown.later(DAY); assert.equal((await unknown.bridge.dispatch(await unknown.add())).status, "blocked_handoff_capacity");
  }
});

test("GitHub is asked only when the places are full and today's handoffs are not", async () => {
  const f = fixture("pr", false, async () => true); await f.fill(); assert.equal(f.asked(), 0);
  await f.bridge.dispatch(await f.add()); assert.equal(f.asked(), 0); f.later(DAY); await f.bridge.dispatch(await f.add()); assert.equal(f.asked(), 3);
});

test("a pull request is over when it was discarded or when KONG runs its fix, also under a later version", async () => {
  const key = `kong-repair:${"a".repeat(64)}`, merge = "b".repeat(40), later = "c".repeat(40);
  const over = (pull: Partial<Awaited<ReturnType<RepairPullReads["pull"]>>>, running: string | null = null, included = false) => repairPullIsOver({ key, prNumber: 5 }, { pull: async () => ({ state: "closed", merged: true, mergeSha: merge, repository: KONG_REPAIR_REPOSITORY, body: `KONG repair key: ${key}`, ...pull }), running: async () => running, includes: async (now, commit) => { assert.deepEqual([now, commit], [later, merge]); return included; } });
  assert.equal(await over({}, merge), true); assert.equal(await over({}, later, true), true); assert.equal(await over({ merged: false }), true);
  assert.equal(await over({}, later, false), false, "merged and not published"); assert.equal(await over({}, null), false, "KONG not ready"); assert.equal(await over({ state: "open", merged: false }), false);
  assert.equal(await over({ merged: false, body: "another repair" }), false); assert.equal(await over({ merged: false, repository: "x/y" }), false); assert.equal(await repairPullIsOver({ key }, {} as RepairPullReads), false);
});

test("a database code gets the same answer from the bridge and from the maker", async () => {
  const evidence = (errorCode: string) => ({ errorClass: "Error", errorCode, message: "x", locations: [{ filePath: "shared/math.ts", lineNumber: 1 }] });
  for (const code of ["23505", "22P02", "TYPE_ERROR"]) { const f = fixture("pr", false); assert.equal((await f.bridge.dispatch(await f.add(code))).status, "handoff_created"); assert.equal(validatedEvidence(evidence(code)).errorCode, code); }
  for (const code of ["2350", "235050", "23505 x", "2a505", "_ERR", "A"]) { await assert.rejects(fixture("pr", false).add(code)); assert.throws(() => validatedEvidence(evidence(code))); }
});
