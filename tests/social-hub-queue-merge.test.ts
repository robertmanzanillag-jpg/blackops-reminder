// Two copies of the server save the same queue: each one's change stays.
import test from "node:test";
import assert from "node:assert/strict";
import { hydrateSocialHub, kvFlushOrThrow, kvRefresh, memoryBackend } from "../server/social-hub/persist";
import { mergeHubStates, persistentSocialHubStore, SocialHub, type SocialHubState } from "../server/social-hub/scheduler";

const NOW = Date.parse("2026-06-01T10:00:00Z"), input = (caption: string) => ({ brand: "b", caption, mediaKind: "none" as const, mediaUrls: [], targets: [{ network: "x" as const, accountId: "a" }], createdBy: "robert", publishAt: new Date(NOW - 1000).toISOString() });
const edit = (raw: string | null, f: (s: SocialHubState) => void) => { const s = JSON.parse(raw ?? '{"posts":[],"metrics":[]}'); f(s); return JSON.stringify(s); };
const extra = (id: string, status = "scheduled") => ({ ...input(id), id, status, createdAt: "", results: [{ network: "x", accountId: "a", status: "pending", attempts: 0 }] }) as any;

/** This copy of the server, and `other`, which writes to the same row just before our next save. */
async function world() {
  const rows = memoryBackend(); let other: Array<(s: SocialHubState) => void> = [], sent = 0;
  const intrude = async () => { const f = other.shift(); if (f) await rows.write("state", edit(await rows.read("state"), f)); };
  await hydrateSocialHub(["state"], { ...rows, swap: async (k, e, v) => { await intrude(); return rows.swap(k, e, v); } });
  const hub = new SocialHub({ store: persistentSocialHubStore(), credentials: { get: async (network, accountId) => ({ network, accountId, accessToken: "t" }) }, publishingEnabled: true, now: () => new Date(NOW), providers: { x: { network: "x", publish: async () => { sent++; return { externalId: "1" }; } } } });
  return { hub, other: (...f: typeof other) => { other = f; }, saved: async () => JSON.parse((await rows.read("state"))!) as SocialHubState, sent: () => sent };
}

test("a post queued by another copy is not lost, however many times it gets there first", async () => {
  const w = await world(); w.hub.create(input("one")); await kvFlushOrThrow();
  w.other(...["b1", "b2", "b3", "b4"].map((id) => (s: SocialHubState) => { s.posts.push(extra(id)); }));
  const two = w.hub.create(input("two")); w.hub.create(input("three")); await kvFlushOrThrow();
  const captions = (await w.saved()).posts.map((p) => p.caption).sort(); assert.deepEqual(captions, ["b1", "b2", "b3", "b4", "one", "three", "two"]);
  assert.equal(w.hub.list().length, 7, "and this copy knows them too"); assert.ok(w.hub.get(two.id));
});

test("changes to different posts both stay; on the same post what happened wins over what was planned", async () => {
  const w = await world(), a = w.hub.create(input("a")), b = w.hub.create(input("b")); await kvFlushOrThrow();
  w.other((s) => { s.posts.find((p) => p.id === b.id)!.status = "published"; }); w.hub.cancel(a.id); await kvFlushOrThrow();
  assert.deepEqual((await w.saved()).posts.map((p) => p.status), ["cancelled", "published"]);
  w.other((s) => { s.posts.find((p) => p.id === a.id)!.status = "failed"; }); await kvRefresh("state"); assert.equal(w.hub.get(a.id)!.status, "cancelled");
  const state = (status: string, metrics: any[] = [], at?: string) => JSON.stringify({ posts: [extra("p", status)], metrics, ...(at ? { metricsAttemptedAt: at } : {}) });
  for (const [ours, theirs, wins] of [["publishing", "cancelled", "cancelled"], ["scheduled", "published", "published"], ["published", "cancelled", "published"], ["cancelled", "failed", "failed"]]) for (const [x, y] of [[ours, theirs], [theirs, ours]])
    assert.equal(JSON.parse(mergeHubStates(state("pending_approval"), state(x), state(y))).posts[0].status, wins, `${x}/${y}`);
  const m = (n: number) => ({ network: "x", accountId: "a", externalId: "1", capturedAt: String(n) }), joined = JSON.parse(mergeHubStates(state("published", [m(1)], "1"), state("published", [m(1), m(2)], "3"), state("published", [m(1), m(3)], "2")));
  assert.deepEqual(joined.metrics.map((x: any) => x.capturedAt), ["1", "3", "2"]); assert.equal(joined.metricsAttemptedAt, "3");
});

test("cancelled in another copy just before it goes out: it does not go out", async () => {
  const w = await world(), a = w.hub.create(input("a")); await kvFlushOrThrow();
  w.other((s) => { s.posts.find((p) => p.id === a.id)!.status = "cancelled"; }); await w.hub.runDue(); await kvFlushOrThrow();
  assert.equal(w.sent(), 0); assert.equal((await w.saved()).posts[0].status, "cancelled");
});
