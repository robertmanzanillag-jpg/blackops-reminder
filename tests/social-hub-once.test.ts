// Two copies of the server (Autoscale, or a new version starting while the old one ends) and one post: it goes out once.
import test from "node:test";
import assert from "node:assert/strict";
import { mergeHubStates, SocialHub, type SocialHubState, type SocialHubStore } from "../server/social-hub/scheduler";
import { SocialPublishError, TIKTOK_PROVIDERS, tiktokProviderFor, type SocialProvider } from "../server/social-hub/providers";

const T0 = Date.parse("2026-06-01T14:00:00Z"), MIN = 60_000;
const input = { brand: "clippers-streamers", caption: "x", mediaKind: "video" as const, mediaUrls: ["https://x/v.mp4"], targets: [{ network: "tiktok" as const, accountId: "a" }], createdBy: "robert", publishAt: new Date(T0).toISOString(), expiresAt: new Date(T0 + 60 * MIN).toISOString() };
const pause = () => new Promise((r) => setTimeout(r, 5));

function world() {
  const w = { now: T0 + MIN, sent: [] as string[], rows: new Map<string, string>([["state", '{"posts":[],"metrics":[]}']]), claimsDown: false, settleDown: false, answer: async (): Promise<{ externalId: string }> => { await pause(); return { externalId: "p1" }; } };
  const provider: SocialProvider = { ...TIKTOK_PROVIDERS.official, publish: async (post) => { w.sent.push(post.id); return w.answer(); } };
  /** Each copy has its own memory, like server/social-hub/persist.ts, over the same rows. */
  const copy = () => {
    let memory: SocialHubState = JSON.parse(w.rows.get("state")!);
    const store: SocialHubStore = { load: () => structuredClone(memory), save: (s) => { memory = structuredClone(s); w.rows.set("state", JSON.stringify(s)); },
      refresh: async () => { await pause(); memory = JSON.parse(w.rows.get("state")!); },
      claim: async (k, v) => { await pause(); if (w.claimsDown) throw new Error("db"); if (w.rows.has(k)) return w.rows.get(k)!; w.rows.set(k, v); return null; },
      peek: async (k) => w.rows.get(k) ?? null,
      settle: async (k, v) => { if (w.settleDown) throw new Error("db"); w.rows.set(k, v); } };
    return Object.assign(new SocialHub({ store, credentials: { get: async (network, accountId) => ({ network, accountId, accessToken: "t" }) }, providers: { tiktok: provider }, publishingEnabled: true, now: () => new Date(w.now) }), { store });
  };
  return { w, copy };
}

test("two copies and several visits at the same moment: one publication", async () => {
  const { w, copy } = world(), a = copy(), post = a.create(input), b = copy();
  await Promise.all([a.runDue(), b.runDue(), a.runDue(), b.runDue()]); await b.runDue();
  assert.equal(w.sent.length, 1); assert.equal(a.get(post.id)!.status, "published");
  assert.equal(b.get(post.id)!.status, "published"); assert.equal(b.get(post.id)!.results[0].externalId, "p1");
});

test("an old copy of the queue saved over the new one does not send it again, and gets the real outcome back", async () => {
  const { w, copy } = world(), a = copy(), post = a.create(input), old = copy();
  await a.runDue(); old.create({ ...input, caption: "other", publishAt: new Date(T0 + 300 * MIN).toISOString(), expiresAt: undefined }); // saves its own idea of the queue
  assert.equal(JSON.parse(w.rows.get("state")!).posts[0].status, "scheduled"); await copy().runDue();
  assert.equal(w.sent.length, 1); assert.equal(copy().get(post.id)!.status, "published"); assert.equal(copy().get(post.id)!.results[0].externalId, "p1");
});

test("a copy that dies half way: nobody repeats it, and it ends as unconfirmed", async () => {
  const { w, copy } = world(), a = copy(), post = a.create(input); w.settleDown = true; await a.runDue();
  const s = JSON.parse(w.rows.get("state")!); s.posts[0].status = "scheduled"; s.posts[0].results[0] = { network: "tiktok", accountId: "a", status: "pending", attempts: 0 }; delete s.posts[0].tries; w.rows.set("state", JSON.stringify(s));
  await copy().runDue(); assert.equal(copy().get(post.id)!.status, "publishing", "it may still be at it");
  s.posts[0].status = "publishing"; w.rows.set("state", JSON.stringify(s)); await copy().runDue(); assert.equal(copy().get(post.id)!.status, "publishing");
  w.now += 16 * MIN; await copy().runDue(); assert.equal(copy().get(post.id)!.status, "failed"); assert.match(copy().get(post.id)!.results[0].error!, /No se repite/); assert.equal(w.sent.length, 1);
});

test("the outcome lost under an old copy is recovered from the claim, also when it was left as publishing", async () => {
  const { w, copy } = world(), a = copy(), post = a.create(input); await a.runDue();
  const s = JSON.parse(w.rows.get("state")!); s.posts[0].status = "publishing"; s.posts[0].results[0] = { network: "tiktok", accountId: "a", status: "pending", attempts: 0 }; delete s.posts[0].tries; w.rows.set("state", JSON.stringify(s));
  await copy().runDue(); assert.equal(copy().get(post.id)!.status, "published"); assert.equal(w.sent.length, 1);
});

test("marked as publishing by this version and not claimed: nothing was sent, so it goes out", async () => {
  const { w, copy } = world(), a = copy(), post = a.create(input), s = JSON.parse(w.rows.get("state")!); Object.assign(s.posts[0], { status: "publishing", claim: `publish:${post.id}:${post.publishAt}:0:0` }); w.rows.set("state", JSON.stringify(s));
  const b = copy(); await b.runDue(); assert.equal(b.get(post.id)!.status, "published"); assert.equal(w.sent.length, 1); assert.equal(b.get(post.id)!.claim, undefined, "the mark does not outlive the publication");
});

test("left as publishing by the older version, which sent without a mark or a claim: unconfirmed, never sent again", async () => {
  // What that version saved before it sent: the status and nothing else. One of a minute ago, one of 40 days ago, one with no limit.
  for (const [age, expiresAt] of [[MIN, input.expiresAt], [40 * 1440 * MIN, undefined], [MIN, undefined]] as const) {
    const { w, copy } = world(), a = copy(), post = a.create({ ...input, expiresAt }), s = JSON.parse(w.rows.get("state")!); s.posts[0].status = "publishing"; w.rows.set("state", JSON.stringify(s)); w.now = T0 + age;
    await copy().runDue(); w.now += 20 * MIN; await Promise.all([copy().runDue(), copy().runDue()]); const p = copy().get(post.id)!;
    assert.equal(w.sent.length, 0); assert.equal(p.status, "failed"); assert.equal(p.results[0].unconfirmed, true); assert.match(p.results[0].error!, /sin confirmar/);
    assert.throws(() => copy().reschedule(post.id, new Date(w.now).toISOString()), /sin confirmar/); await assert.rejects(copy().publishNow(post.id)); assert.equal(w.sent.length, 0);
  }
});

/** Two networks, the second one not connected yet. */
function pair() {
  const { w, copy } = world(), sent: string[] = [], connected = new Set(["x"]); let renewalFails = false;
  const net = (network: "x" | "threads"): SocialProvider => ({ network, publish: async () => { sent.push(network); return { externalId: `${network}-1` }; } });
  const open = () => new SocialHub({ store: copy().store, providers: { x: net("x"), threads: net("threads") }, publishingEnabled: true, now: () => new Date(w.now),
    credentials: { get: async (network, accountId) => { if (renewalFails && network === "threads") throw new Error("invalid_grant"); return connected.has(network) ? { network, accountId, accessToken: "t" } : null; } } });
  const post = open().create({ ...input, expiresAt: undefined, mediaKind: "none", mediaUrls: [], targets: [{ network: "x", accountId: "a" }, { network: "threads", accountId: "a" }] });
  return { w, open, sent, post, connected, renewal: (fails: boolean) => { renewalFails = fails; } };
}

test("one network out and the other not connected: once connected it is really sent, and only there", async () => {
  const p = pair(); await p.open().runDue(); assert.equal(p.open().get(p.post.id)!.status, "partially_published");
  for (let i = 0; i < 3; i++) await p.open().publishNow(p.post.id); assert.deepEqual(p.sent, ["x"], "asking again before connecting sends nothing");
  p.connected.add("threads"); await Promise.allSettled([p.open().publishNow(p.post.id), p.open().publishNow(p.post.id)]); // two copies at once
  await p.open().runDue(); const done = p.open().get(p.post.id)!; assert.deepEqual(p.sent, ["x", "threads"]); assert.equal(done.status, "published"); assert.deepEqual(done.results.map((r) => r.error), [undefined, undefined]);
  await assert.rejects(p.open().publishNow(p.post.id)); assert.equal(p.sent.length, 2);
});

test("a permission that cannot be renewed does not lose what the other network answered", async () => {
  const p = pair(); p.connected.add("threads"); p.renewal(true); await p.open().runDue(); const half = p.open().get(p.post.id)!;
  assert.equal(half.status, "partially_published"); assert.equal(half.results[0].externalId, "x-1"); assert.equal(half.results[1].unconfirmed, undefined);
  p.renewal(false); await p.open().publishNow(p.post.id); assert.deepEqual(p.sent, ["x", "threads"]);
});

test("half out and then the older version dies: what went out stays published and the rest is unconfirmed", async () => {
  const p = pair(); await p.open().runDue(); p.connected.add("threads"); const s = JSON.parse(p.w.rows.get("state")!); s.posts[0].status = "publishing"; p.w.rows.set("state", JSON.stringify(s));
  await p.open().runDue(); await assert.rejects(p.open().publishNow(p.post.id), /míralo en la red/); const left = p.open().get(p.post.id)!; assert.deepEqual(p.sent, ["x"]); assert.equal(left.status, "partially_published"); assert.deepEqual(left.results.map((r) => r.unconfirmed), [undefined, true]);
});

test("without the database nothing goes out, and the next visit does it", async () => {
  const { w, copy } = world(), a = copy(), post = a.create(input); w.claimsDown = true;
  await assert.rejects(a.runDue()); assert.equal(w.sent.length, 0); assert.equal(a.get(post.id)!.status, "scheduled");
  w.claimsDown = false; await a.runDue(); assert.equal(w.sent.length, 1);
});

test("TikTok: a lost answer is not sent again; a clear refusal can be moved and published", async () => {
  const { w, copy } = world(), a = copy(), post = a.create(input); w.answer = async () => { throw new Error("socket closed"); };
  await a.runDue(); assert.equal(w.sent.length, 1); assert.equal(a.get(post.id)!.status, "failed");
  w.answer = async () => { throw new SocialPublishError("tiktok", "busy"); }; const next = a.create({ ...input, caption: "2" }); await a.runDue(); assert.equal(w.sent.length, 4, "a clear answer is tried three times");
  w.answer = async () => ({ externalId: "p9" }); a.reschedule(next.id, new Date(w.now - 1).toISOString()); // the owner asks for it again
  await a.runDue(); assert.equal(a.get(next.id)!.results[0].attempts, 4); assert.equal(a.get(next.id)!.status, "published");
});

test("TikTok goes through one interface: another service is one entry, and an unknown name sends nothing", async () => {
  assert.deepEqual(Object.keys(TIKTOK_PROVIDERS), ["official"]); assert.equal(tiktokProviderFor(), TIKTOK_PROVIDERS.official);
  const calls: string[] = [], f = (async (u: string) => { calls.push(u); return new Response("{}"); }) as any, cred = { network: "tiktok" as const, accountId: "a", accessToken: "t" };
  for (const name of ["other", "constructor", "__proto__"]) await assert.rejects(tiktokProviderFor(name).publish({} as any, {} as any, cred, f), /no es un servicio conocido/); assert.equal(calls.length, 0);
  // What another service would have to give: publish, public id and numbers. Nothing of TikTok's own API is asked.
  const other: SocialProvider = { network: "tiktok", publish: async () => ({ externalId: "job" }), resolvePost: async () => ({ postId: "7400000000000000009" }), metrics: async (id) => ({ views: id.length }) };
  let state: SocialHubState = { posts: [], metrics: [] };
  const hub = new SocialHub({ store: { load: () => structuredClone(state), save: (s) => { state = s; } }, credentials: { get: async () => cred }, fetchImpl: f, providers: { tiktok: tiktokProviderFor("other", { other }) }, publishingEnabled: true, now: () => new Date(T0 + MIN) });
  hub.create(input); await hub.runDue(); await hub.collectMetrics(); assert.equal(calls.length, 0);
  assert.equal(hub.metricsHistory("robert")[0].externalId, "7400000000000000009"); assert.equal(hub.metricsHistory("robert")[0].snapshots[0].views, 19);
});

test("more than 24 hours late: it waits for the owner with a reason, and never goes out by itself", async () => {
  const DAY = 1440 * MIN, late = { ...input, expiresAt: undefined };
  for (const [age, sent] of [[DAY, 1], [DAY + 1, 0], [30 * DAY, 0]]) {
    const { w, copy } = world(), a = copy(), post = a.create(late); w.now = T0 + age; await copy().runDue(); await Promise.all([copy().runDue(), copy().runDue()]); assert.equal(w.sent.length, sent, String(age));
    const p = copy().get(post.id)!; if (!sent) { assert.equal(p.status, "scheduled"); assert.match(p.held!, /más de 24 horas/); assert.equal(p.results[0].attempts, 0); }
  }
  const held = async () => { const { w, copy } = world(), id = copy().create(late).id; w.now = T0 + 30 * DAY; await copy().runDue(); assert.ok(copy().get(id)!.held); return { w, copy, id }; };
  const now = await held(); assert.equal((await now.copy().publishNow(now.id)).status, "published"); assert.equal(now.w.sent.length, 1); assert.equal(now.copy().get(now.id)!.held, undefined);
  const moved = await held(); moved.copy().reschedule(moved.id, new Date(moved.w.now + MIN).toISOString()); await moved.copy().runDue(); assert.equal(moved.w.sent.length, 0); moved.w.now += 2 * MIN; await moved.copy().runDue(); assert.equal(moved.w.sent.length, 1);
  const gone = await held(); gone.copy().cancel(gone.id); await gone.copy().runDue(); assert.equal(gone.w.sent.length, 0); assert.equal(gone.copy().get(gone.id)!.status, "cancelled");
  // An old one does not stop the one that is on time; one with a limit is cancelled as always.
  const { w, copy } = world(), a = copy(), old = a.create(late), limited = a.create(input), fresh = a.create({ ...late, publishAt: new Date(T0 + 30 * DAY).toISOString() }); w.now = T0 + 30 * DAY + MIN; await a.runDue();
  assert.deepEqual(w.sent, [fresh.id]); assert.ok(a.get(old.id)!.held); assert.equal(a.get(limited.id)!.status, "cancelled");
});

test("held here while the owner moves it in another copy: the owner's hour stays", () => {
  const p = { id: "1", status: "scheduled", publishAt: "old", results: [] }, q = (x: object) => JSON.stringify({ posts: [x], metrics: [] }), held = { ...p, held: "late" }, moved = { ...p, publishAt: "new" };
  for (const [ours, theirs] of [[held, moved], [moved, held]]) { const got = JSON.parse(mergeHubStates(q(p), q(ours), q(theirs))).posts[0]; assert.equal(got.publishAt, "new"); assert.equal(got.held, undefined); }
});

test("a TikTok draft sent and another network that failed: only the failed one is asked again", async () => {
  const { w, copy } = world(), sent: string[] = []; let fails = true;
  const open = () => new SocialHub({ store: copy().store, publishingEnabled: true, now: () => new Date(w.now), credentials: { get: async (network, accountId) => ({ network, accountId, accessToken: "t" }) }, providers: {
    tiktok: { network: "tiktok", publish: async () => { sent.push("tiktok"); return { externalId: "job", draft: true }; }, resolvePost: async () => ({ live: true, postId: "7400000000000000009" }) },
    facebook: { network: "facebook", publish: async () => { sent.push("facebook"); if (fails) throw new SocialPublishError("facebook", "busy"); await open().checkDrafts(); return { externalId: "f1" }; } } } });
  const post = open().create({ ...input, targets: [{ network: "tiktok", accountId: "a", options: { delivery: "inbox" } }, { network: "facebook", accountId: "b" }] });
  await open().runDue(); assert.equal(open().get(post.id)!.status, "draft_sent"); assert.deepEqual(sent, ["tiktok", "facebook", "facebook", "facebook"]);
  await open().runDue(); assert.equal(sent.length, 4, "never by itself"); sent.length = 0; fails = false;
  await Promise.allSettled([open().publishNow(post.id), open().publishNow(post.id)]); assert.deepEqual(sent, ["facebook"]); assert.equal(open().get(post.id)!.results[1].status, "published");
  await open().checkDrafts(); const done = open().get(post.id)!; assert.equal(done.status, "published"); assert.equal(done.results[0].postId, "7400000000000000009");
  // A draft alone, or with a network that is not known, has nothing to ask again.
  for (const other of [[], [{ network: "facebook", accountId: "b" }]] as const) { const s = JSON.parse(w.rows.get("state")!); s.posts[0].status = "draft_sent"; s.posts[0].results = [{ network: "tiktok", accountId: "a", status: "draft", attempts: 1 }, ...other.map((o) => ({ ...o, status: "failed", unconfirmed: true, attempts: 1 }))]; w.rows.set("state", JSON.stringify(s));
    await assert.rejects(open().publishNow(post.id), /bandeja de TikTok/); } assert.deepEqual(sent, ["facebook"]);
});

/** A post exactly as the older server wrote it: no tries, no claim, no proof; a lost answer is a plain failure. */
const oldPost = (status: string, results: object[], extra: object = {}) => ({ brand: "b", caption: "c", mediaKind: "none", mediaUrls: [], createdBy: "robert", targets: [{ network: "x", accountId: "a" }, { network: "threads", accountId: "a" }], id: "old", publishAt: new Date(T0).toISOString(), createdAt: new Date(T0 - MIN).toISOString(), status, approvedBy: "robert", results, ...extra });
const was = { out: { network: "x", accountId: "a", status: "published", attempts: 1, externalId: "1", url: "https://x.com/i/web/status/1" }, lost: (network: string) => ({ network, accountId: "a", status: "failed", attempts: 3, error: "fetch failed" }), never: { network: "threads", accountId: "a", status: "failed", attempts: 0, error: "cuenta no conectada" } };

test("older server, partly published with a lost answer: the lost one is never sent again", async () => {
  const p = pair(); p.connected.add("threads"); p.w.rows.set("state", JSON.stringify({ posts: [oldPost("partially_published", [was.out, was.lost("threads")])], metrics: [] }));
  const seen = p.open().get("old")!; assert.equal(seen.results[1].unconfirmed, true); assert.match(seen.results[1].error!, /Míralo en la red.*fetch failed/);
  await p.open().runDue(); await assert.rejects(p.open().publishNow("old"), /míralo en la red/); assert.throws(() => p.open().reschedule("old", new Date(p.w.now).toISOString())); await p.open().runDue(); assert.deepEqual(p.sent, []);
  p.w.rows.set("state", JSON.stringify({ posts: [oldPost("partially_published", [was.out, was.never])], metrics: [] })); // never connected: nothing was sent
  await p.open().publishNow("old"); assert.deepEqual(p.sent, ["threads"]); assert.equal(p.open().get("old")!.status, "published");
});

test("older server, all lost: it cannot be moved, and one already moved there sends nothing", async () => {
  const p = pair(), set = (...a: Parameters<typeof oldPost>) => p.w.rows.set("state", JSON.stringify({ posts: [oldPost(...a)], metrics: [] })), at = new Date(p.w.now - 1).toISOString(); p.connected.add("threads");
  set("failed", [was.lost("x"), was.lost("threads")]); assert.throws(() => p.open().reschedule("old", at), /sin confirmar/); await assert.rejects(p.open().publishNow("old")); await p.open().runDue(); assert.deepEqual(p.sent, []);
  set("scheduled", [was.lost("x"), was.lost("threads")], { publishAt: at }); await p.open().runDue(); assert.deepEqual(p.sent, []); assert.equal(p.open().get("old")!.status, "failed"); // moved on the older server before the change
  set("scheduled", [was.lost("x"), was.lost("threads")]); await p.open().publishNow("old"); assert.deepEqual(p.sent, []);
  set("failed", [was.lost("x"), was.never]); p.open().reschedule("old", at); await p.open().runDue(); assert.deepEqual(p.sent, ["threads"], "only the one that was never sent");
});

test("back to the older server and forward again: what it tried in between is not trusted either", async () => {
  const p = pair(); p.connected.add("threads"); p.w.rows.set("state", JSON.stringify({ posts: [oldPost("partially_published", [was.out, { ...was.lost("threads"), notSent: 1, attempts: 2 }], { tries: 1 })], metrics: [] }));
  await assert.rejects(p.open().publishNow("old")); assert.deepEqual(p.sent, []);
});

test("YouTube: five held posts published by hand are three a day, by the day they really go out", async () => {
  const DAY = 1440 * MIN, run = async (ask: (hub: () => SocialHub, ids: string[]) => Promise<unknown>, answer = async () => ({ externalId: "v" })) => { const { w, copy } = world(), sent: string[] = [];
    const open = () => new SocialHub({ store: copy().store, publishingEnabled: true, now: () => new Date(w.now), credentials: { get: async (network, accountId) => ({ network, accountId, accessToken: "t" }) }, providers: { youtube: { network: "youtube", publish: async (p) => { sent.push(p.id); await pause(); return answer(); } } } });
    const h = open(), make = (age: number) => h.create({ ...input, expiresAt: undefined, targets: [{ network: "youtube", accountId: "c", options: { title: "t" } }], publishAt: new Date(T0 - age * DAY).toISOString() }).id, ids = [2, 3, 4, 5, 6].map(make); await open().runDue(); assert.equal(sent.length, 0);
    await ask(open, ids); return { w, open, sent, ids, h }; };
  const byHand = async (open: () => SocialHub, ids: string[]) => { for (const id of ids) await open().publishNow(id); };
  const a = await run(byHand); assert.equal(a.sent.length, 3); assert.match(a.open().get(a.ids[4])!.results[0].error!, /dailyCapReached/); assert.equal(a.open().get(a.ids[4])!.results[0].attempts, 0);
  a.open().create({ ...input, expiresAt: undefined, targets: [{ network: "youtube", accountId: "c", options: { title: "t" } }] }); await a.open().runDue(); assert.equal(a.sent.length, 3, "nor one planned for today");
  a.w.now += DAY; a.open().reschedule(a.ids[3], new Date(a.w.now - 1).toISOString()); await a.open().runDue(); assert.equal(a.sent.length, 4, "the next day there is room");
  const lost = await run(byHand, async () => { throw new Error("socket closed"); }); assert.equal(lost.sent.length, 3, "one without an answer may have gone out");
  const one = await run(async (open, ids) => { const hub = open(); await Promise.allSettled(ids.map((id) => hub.publishNow(id))); }); assert.equal(one.sent.length, 3, "five clicks at once");
});
