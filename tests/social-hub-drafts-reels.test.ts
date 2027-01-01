// Free routes for the clips: a draft in the account's TikTok inbox, and a Reel on our own Facebook page.
import test from "node:test";
import assert from "node:assert/strict";
import { memorySocialHubStore, SocialHub } from "../server/social-hub/scheduler";
import { TIKTOK_PENDING_DRAFTS } from "../server/social-hub/providers";

const NOW = Date.parse("2026-06-01T10:00:00Z"), H = 3_600_000, iso = (at: number) => new Date(at).toISOString();
type Net = (url: string, body: any, init: RequestInit) => unknown;
function world(net: Net) {
  const w = { now: NOW, calls: [] as string[], bodies: [] as any[] };
  const f = (async (u: unknown, init: RequestInit = {}) => { const url = String(u), raw = String(init.body ?? ""); w.calls.push(url); const body = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw)); w.bodies.push(body); const out = net(url, body, init); return out instanceof Response ? out : Response.json(out); }) as any;
  const hub = new SocialHub({ store: memorySocialHubStore(), credentials: { get: async (network, accountId) => ({ network, accountId, accessToken: "t" }) }, fetchImpl: f, publishingEnabled: true, autoApproveBrands: ["clippers-streamers"], now: () => new Date(w.now) });
  const add = (network: "tiktok" | "facebook", options: Record<string, string>, accountId = "a") => hub.create({ brand: "clippers-streamers", caption: "Texto con crédito", mediaKind: "video", mediaUrls: ["https://x/v.mp4"], targets: [{ network, accountId, options }], createdBy: "office:clippers-streamers", publishAt: iso(w.now - 1) });
  return Object.assign(w, { hub, add });
}
const inbox = { delivery: "inbox" };
const on = async (work: () => Promise<void>) => { process.env.SOCIAL_HUB_TIKTOK_INBOX_ENABLED = "true"; try { await work(); } finally { delete process.env.SOCIAL_HUB_TIKTOK_INBOX_ENABLED; } };

test("TikTok drafts are off by default: nothing is sent, and never by the direct route instead", async () => {
  const w = world(() => ({})), p = w.add("tiktok", inbox); await w.hub.runDue();
  assert.equal(w.calls.length, 0); assert.equal(w.hub.get(p.id)!.status, "failed"); assert.match(w.hub.get(p.id)!.results[0].error!, /apagados/);
});

test("a draft is 'borrador enviado' until TikTok says that it was published, and has no results until anybody can see it", () => on(async () => {
  let status = "PROCESSING_DOWNLOAD", ids = "";
  const w = world((url) => url.includes("/inbox/video/init/") ? { data: { publish_id: "v_inbox~1" }, error: { code: "ok" } }
    : url.includes("/status/fetch/") ? new Response(`{"data":{"status":"${status}"${ids}}}`)
    : { data: { videos: [{ id: "7400000000000000009", create_time: (NOW + 30 * H) / 1000, view_count: 50 }] } });
  const p = w.add("tiktok", inbox), at = () => { const x = w.hub.get(p.id)!; return [x.status, x.results[0].status, x.results[0].inInbox ?? false, x.results[0].postId ?? null]; };
  await w.hub.runDue();
  assert.deepEqual(w.calls, ["https://open.tiktokapis.com/v2/post/publish/inbox/video/init/"]); assert.deepEqual(w.bodies[0], { source_info: { source: "PULL_FROM_URL", video_url: "https://x/v.mp4" } });
  assert.deepEqual(at(), ["draft_sent", "draft", false, null]); await w.hub.checkDrafts(); assert.deepEqual(at(), ["draft_sent", "draft", false, null]);
  status = "SEND_TO_USER_INBOX"; await w.hub.checkDrafts(); await w.hub.collectMetrics(); assert.deepEqual(at(), ["draft_sent", "draft", true, null]);
  assert.deepEqual(w.hub.metricsHistory("office:clippers-streamers"), []); assert.equal((await w.hub.runDue()).length, 0); await assert.rejects(w.hub.publishNow(p.id)); assert.throws(() => w.hub.cancel(p.id), /Bórralo allí/);
  w.now += 31 * H; status = "PUBLISH_COMPLETE"; await w.hub.checkDrafts(); assert.deepEqual(at(), ["published", "published", true, null]);
  await w.hub.collectMetrics(); assert.equal(w.hub.metricsHistory("office:clippers-streamers")[0].snapshots.length, 0, "published, but not public yet");
  ids = ',"publicaly_available_post_id":[7400000000000000009]'; await w.hub.collectMetrics();
  const row = w.hub.metricsHistory("office:clippers-streamers")[0]; assert.equal(row.externalId, "7400000000000000009"); assert.equal(row.publishedAt, iso(NOW + 30 * H), "when the owner published it, not when we sent it"); assert.equal(row.snapshots[0].views, 50);
  assert.equal(w.calls.filter((u) => u.includes("/init/")).length, 1);
}));

test("a draft that TikTok refuses later, and a refusal inside a good answer, are failures", () => on(async () => {
  const w = world((url) => url.includes("/init/") ? { data: { publish_id: "v1" } } : { data: { status: "FAILED", fail_reason: "duration_check_failed" } }), p = w.add("tiktok", inbox);
  await w.hub.runDue(); await w.hub.checkDrafts(); assert.equal(w.hub.get(p.id)!.status, "failed"); assert.match(w.hub.get(p.id)!.results[0].error!, /duration_check_failed/);
  const no = world(() => ({ data: {}, error: { code: "spam_risk_too_many_pending_share" } })), q = no.add("tiktok", inbox); await no.hub.runDue(); assert.equal(no.calls.length, 1); assert.match(no.hub.get(q.id)!.results[0].error!, /pending_share/);
  const odd = world(() => ({ data: {} })), r = odd.add("tiktok", inbox); await odd.hub.runDue(); assert.equal(odd.calls.length, 1); assert.equal(odd.hub.get(r.id)!.results[0].unconfirmed, true);
}));

test("never a sixth draft waiting in one account; publishing one or a day passing makes room", () => on(async () => {
  let done = ""; const w = world((url, body) => url.includes("/init/") ? { data: { publish_id: `v${w.calls.length}` } } : { data: { status: body.publish_id === done ? "PUBLISH_COMPLETE" : "SEND_TO_USER_INBOX" } });
  const sent = () => w.calls.filter((u) => u.includes("/init/")).length;
  for (let i = 0; i < 6; i++) { w.add("tiktok", inbox); await w.hub.runDue(); } assert.equal(sent(), TIKTOK_PENDING_DRAFTS); assert.equal(w.hub.pendingDrafts("a"), 5);
  w.add("tiktok", inbox, "other"); await w.hub.runDue(); assert.equal(sent(), 6, "another account has its own");
  done = "v1"; await w.hub.checkDrafts(); w.add("tiktok", inbox); await w.hub.runDue(); assert.equal(sent(), 7);
  w.now += 25 * H; w.add("tiktok", inbox); await w.hub.runDue(); assert.equal(sent(), 8);
}));

test("a Reel: three steps, only the last one is public, and views only when Meta gives them", async () => {
  let status: any = { video_status: "processing" }, views: unknown;
  const w = world((url, body, init) => url.endsWith("/video_reels") ? body.upload_phase === "start" ? { video_id: "123456789012345", upload_url: "x" } : { success: true }
    : url.startsWith("https://rupload.facebook.com/") ? (assert.equal((init.headers as any).file_url, "https://x/v.mp4"), { success: true })
    : url.includes("fields=status") ? { status } : { data: [{ name: "blue_reels_play_count", values: [{ value: views }] }, { name: "post_video_likes_by_reaction_type", values: [{ value: { REACTION_LIKE: 3, REACTION_LOVE: 1 } }] }, { name: "post_video_social_actions", values: [{ value: { COMMENT: 2, SHARE: 5 } }] }] });
  const p = w.add("facebook", { format: "reel" }); await w.hub.runDue();
  assert.equal(w.hub.get(p.id)!.results[0].externalId, "reel:123456789012345"); assert.deepEqual([w.bodies[2].upload_phase, w.bodies[2].video_state, w.bodies[2].description], ["finish", "PUBLISHED", "Texto con crédito"]);
  await w.hub.collectMetrics(); assert.equal(w.hub.metricsHistory("office:clippers-streamers")[0].snapshots.length, 0, "no number is not a zero");
  status = { video_status: "ready", publishing_phase: { status: "complete", publish_status: "published" } }; views = 321; await w.hub.collectMetrics();
  const s = w.hub.metricsHistory("office:clippers-streamers")[0].snapshots[0]; assert.deepEqual([s.views, s.likes, s.comments, s.shares], [321, 4, 2, 5]);
  const bad = world((url, body) => url.endsWith("/video_reels") ? body.upload_phase === "start" ? { video_id: "1" } : { success: true } : url.startsWith("https://rupload") ? { success: true } : { status: { video_status: "error" } }), q = bad.add("facebook", { format: "reel" });
  await bad.hub.runDue(); await bad.hub.collectMetrics(); assert.equal(bad.hub.get(q.id)!.status, "failed");
  // Lost at the last step: once. Lost while Meta takes the file: again, because nothing is public yet.
  for (const [step, finals, state] of [["finish", 1, "failed"], ["rupload", 1, "published"]] as const) { let n = 0; const c = world((url, body) => { if ((step === "rupload" ? url.includes("rupload") : body.upload_phase === "finish") && n++ === 0) throw new TypeError("fetch failed"); return url.endsWith("/video_reels") && body.upload_phase === "start" ? { video_id: "1" } : { success: true }; });
    const x = c.add("facebook", { format: "reel" }); await c.hub.runDue(); assert.equal(c.hub.get(x.id)!.status, state, step); assert.equal(c.bodies.filter((b) => b.upload_phase === "finish").length, finals); }
});
