// Every call the hub makes to Meta, against an invented Meta that only knows the current version and refuses what it took away.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { META_VERSION } from "../server/social-hub/meta";
import { hydrateSocialHub, kvFlush, memoryBackend } from "../server/social-hub/persist";
import { memorySocialHubStore, SocialHub } from "../server/social-hub/scheduler";
import { buildAuthUrl, completeOAuth, oauthCredentialStore, upsertTokens } from "../server/social-hub/oauth";
import type { SocialMediaKind, SocialNetwork } from "@shared/social-hub";

Object.assign(process.env, { SOCIAL_HUB_TOKEN_KEY: "k".repeat(32), SOCIAL_HUB_PUBLIC_URL: "https://ops.example", SH_META_CLIENT_ID: "app", SH_META_CLIENT_SECRET: "sec" });
const REMOVED = /post_impressions|page_impressions|total_video_(views|impressions)|metadata=1/; // changelog of v25.0
const no = (message: string) => Response.json({ error: { message, code: 100 } }, { status: 400 });

function meta() {
  const calls: Array<{ method: string; path: string; body: Record<string, string>; token: string | null }> = []; let n = 0;
  const f = (async (u: unknown, init: RequestInit = {}) => {
    const url = new URL(String(u)), body = Object.fromEntries(new URLSearchParams(String(init.body ?? ""))), parts = url.pathname.split("/").filter(Boolean);
    const upload = url.hostname === "rupload.facebook.com"; assert.ok(upload || url.hostname === "graph.facebook.com", url.href);
    assert.equal(parts[upload ? 1 : 0], META_VERSION, `another version: ${url.pathname}`);
    const path = parts.slice(upload ? 2 : 1).join("/"), method = init.method ?? "GET"; calls.push({ method, path, body, token: body.access_token ?? url.searchParams.get("access_token") });
    if (REMOVED.test(url.search)) return no(`invalid metric ${url.search}`);
    if (upload) return Response.json({ success: true });
    if (path === "oauth/access_token") return Response.json({ access_token: url.searchParams.get("grant_type") === "fb_exchange_token" ? "LONG" : "SHORT" });
    if (path === "me/accounts") return Response.json({ data: [{ id: "111", name: "Black Room", access_token: "PAGE1", instagram_business_account: { id: "911", username: "br" } }, { id: "222", name: "Kong", access_token: "PAGE2" }] });
    if (path.endsWith("/video_reels")) return Response.json(body.upload_phase === "start" ? { video_id: "5" } : { success: true });
    if (path.endsWith("/insights")) return Response.json({ data: String(url.searchParams.get("metric")).split(",").map((name) => ({ name, values: [{ value: 7 }] })) });
    if (path.endsWith("/video_insights")) return Response.json({ data: [{ name: "blue_reels_play_count", values: [{ value: 7 }] }] });
    if (url.searchParams.get("fields")?.startsWith("status_code")) return Response.json({ status_code: "FINISHED" });
    if (url.searchParams.get("fields") === "status") return Response.json({ status: { publishing_phase: { status: "complete", publish_status: "published" } } });
    if (method === "GET") return Response.json({ shares: { count: 1 }, reactions: { summary: { total_count: 2 } }, comments: { summary: { total_count: 3 } } });
    if (body.is_carousel_item && body.media_type === "REELS") return no("reels are not supported in carousels");
    return Response.json({ id: `${++n}`, ...(path.endsWith("/feed") || path.endsWith("/photos") ? { post_id: `111_${n}` } : {}) });
  }) as typeof fetch;
  return { f, calls };
}

const V = "https://x/1.mp4", P = "https://x/2.jpg";
const KINDS: Array<[string, SocialNetwork, SocialMediaKind, string[], Record<string, string> | undefined, string[]]> = [
  ["page text", "facebook", "none", [], undefined, ["feed"]], ["page photo", "facebook", "image", [P], undefined, ["photos"]], ["page album", "facebook", "carousel", [P, P], undefined, ["photos", "photos", "feed"]],
  ["page video", "facebook", "video", [V], undefined, ["videos"]], ["page reel", "facebook", "video", [V], { format: "reel" }, ["video_reels", "5", "video_reels"]],
  ["Instagram photo", "instagram", "image", [P], undefined, ["media", "media_publish"]], ["Instagram reel", "instagram", "video", [V], undefined, ["media", "media_publish"]],
  ["Instagram album with a video", "instagram", "carousel", [P, V], undefined, ["media", "media", "media", "media_publish"]],
];
for (const [what, network, mediaKind, mediaUrls, options, writes] of KINDS) test(`${what}: goes out and its numbers come back, with an account connected before the change and no new sign-in`, async () => {
  const backend = memoryBackend(); await hydrateSocialHub(["state", "tokens"], backend);
  // As the hub stored it months ago: no expiry, no renewal token, nothing about a version.
  upsertTokens([{ network, accountId: "111", label: "Black Room", accessToken: "OLD_PAGE_TOKEN", connectedAt: "2026-11-24T00:00:00.000Z" }]); await kvFlush(); await hydrateSocialHub(["state", "tokens"], backend);
  const { f, calls } = meta(), hub = new SocialHub({ store: memorySocialHubStore(), credentials: oauthCredentialStore({ get: async () => null }, f), fetchImpl: f, publishingEnabled: true, now: () => new Date("2026-12-31T10:00:00Z") });
  const post = hub.create({ brand: "blackroom", caption: "hola", mediaKind, mediaUrls, targets: [{ network, accountId: "111", options }], createdBy: "robert", publishAt: "2026-12-31T09:59:00Z" });
  await hub.runDue(); assert.equal(hub.get(post.id)!.status, "published", hub.get(post.id)!.results[0].error);
  assert.deepEqual(calls.filter((c) => c.method === "POST").map((c) => c.path.split("/").at(-1)), writes);
  const { collected, errors } = await hub.collectMetrics(); assert.deepEqual([collected, errors], [1, []]);
  const m = hub.metricsHistory("robert")[0].snapshots[0];
  if (network === "instagram") assert.deepEqual([m.views, m.reach, m.likes, m.saves], [7, 7, 7, 7]); else if (options) assert.equal(m.views, 7); else assert.deepEqual([m.impressions, m.reach, m.clicks, m.likes, m.comments, m.shares], [7, 7, 7, 2, 3, 1]);
  assert.ok(calls.every((c) => c.token === "OLD_PAGE_TOKEN" || c.path === "5"), "the stored token and no other"); assert.ok(!calls.some((c) => c.path.startsWith("oauth") || c.path.startsWith("me")), "no sign-in");
});

test("signing in: the page tokens and the linked Instagram are stored, on the same version", async () => {
  await hydrateSocialHub(["state", "tokens"], memoryBackend()); const { f, calls } = meta(), url = new URL(buildAuthUrl("facebook"));
  assert.equal(url.pathname, `/${META_VERSION}/dialog/oauth`); const rows = await completeOAuth(url.searchParams.get("state")!, "code", f);
  assert.deepEqual(rows.map((r) => [r.network, r.accountId, r.accessToken]), [["facebook", "111", "PAGE1"], ["instagram", "911", "PAGE1"], ["facebook", "222", "PAGE2"]]); assert.equal(calls.length, 3);
});

test("the version is written in one place only", () => {
  const dir = new URL("../server/social-hub/", import.meta.url);
  for (const name of readdirSync(dir).filter((x) => x.endsWith(".ts") && x !== "meta.ts")) assert.doesNotMatch(readFileSync(new URL(name, dir), "utf8"), /facebook\.com\/v\d|facebook\.com\/video-upload\/v\d/, name);
});
