import test from "node:test";
import assert from "node:assert/strict";
import { createMarketingSocialScheduler, getMarketingSocialSyncConfig, snapshotsFromPosts, syncMarketingSocialMetrics, type SocialSnapshot } from "../server/marketing-social-metrics-sync";
import { parseMetricoolTikTokPosts } from "../server/social-analytics/metricool";
import type { SocialAnalyticsProvider } from "../server/social-analytics/provider";
import { executionDiagnostics } from "../server/office-web-role-sources";

const env = { METRICOOL_USER_TOKEN: "tok-real", METRICOOL_USER_ID: "123" } as NodeJS.ProcessEnv;
const now = () => new Date("2026-11-24T15:00:00Z");

test("parses Metricool REST rows into opaque, provider-tagged snapshots without URLs", () => {
  const posts = parseMetricoolTikTokPosts({ data: [{ shareUrl: "https://tiktok.com/@a/video/1", views: 95, likes: 3, reach: 80 }, { views: 10 }] });
  assert.equal(posts.length, 1); assert.equal(posts[0].provider, "metricool"); assert.equal(posts[0].videoId, "1");
  const rows = snapshotsFromPosts(posts, "6431685", "2026-11-24", "metricool");
  assert.equal(rows.length, 1);
  assert.match(rows[0].id, /^metricool-tiktok-[a-f0-9]{32}-2026-11-24$/);
  assert.equal(rows[0].provider, "metricool");
  assert.equal(rows[0].views, 95); assert.equal(rows[0].impressions, 80); assert.equal(rows[0].likes, 3);
  assert.ok(!JSON.stringify(rows).includes("tiktok.com"));
  assert.deepEqual(parseMetricoolTikTokPosts("garbage"), []);
});

test("an alternate provider can be injected via SOCIAL_ANALYTICS_PROVIDER", async () => {
  let recorded: SocialSnapshot[] = [];
  const inHouse: SocialAnalyticsProvider = {
    name: "inhouse", isConfigured: () => true,
    getPostAnalytics: async ({ accountId }) => [{ provider: "inhouse", postId: accountId, videoId: accountId, url: `https://x/video/${accountId}`, publishedAt: "", views: 5, likes: 1, comments: 0, shares: 0 }],
  };
  const result = await syncMarketingSocialMetrics({ env: { SOCIAL_ANALYTICS_PROVIDER: "inhouse" }, providers: { inhouse: inHouse }, now, record: (items) => { recorded = items; return items.length; }, learn: async () => undefined, fetch: (async () => { throw new Error("no network"); }) as typeof fetch });
  assert.equal(result.status, "completed"); assert.equal(recorded.length, 2);
  assert.ok(recorded.every((r) => r.provider === "inhouse" && r.id.startsWith("social-analytics-inhouse-tiktok-")));
});

test("an unknown provider fails closed: records nothing, logs the reason", async () => {
  let wrote = 0, fetched = 0; const logs: string[] = [];
  const result = await syncMarketingSocialMetrics({ env: { ...env, SOCIAL_ANALYTICS_PROVIDER: "nope" }, now, log: (m) => logs.push(m), record: () => { wrote++; return 0; }, fetch: (async () => { fetched++; return new Response("[]"); }) as typeof fetch });
  assert.equal(result.status, "blocked"); assert.equal(result.error, "unknown_social_analytics_provider:nope");
  assert.equal(wrote, 0); assert.equal(fetched, 0); assert.match(logs.join("\n"), /unknown_social_analytics_provider/);
});

test("missing credentials or disabled config records nothing (fail-closed)", async () => {
  let calls = 0;
  const record = () => { calls++; return 0; };
  assert.equal((await syncMarketingSocialMetrics({ env: {}, record, now })).error, "disabled_by_configuration");
  assert.equal((await syncMarketingSocialMetrics({ env: { ...env, MARKETING_SOCIAL_METRICS_SYNC_ENABLED: "false" }, record, now })).status, "blocked");
  assert.equal(calls, 0);
});

test("Metricool is blocked before any adapter, transport, storage or learning action", async () => {
  let calls = 0;
  const deny = (): never => { calls++; throw Error("unexpected side effect"); };
  for (const value of [undefined, "metricool", " MeTrIcOoL "]) {
    const config = { ...env, SOCIAL_ANALYTICS_PROVIDER:value };
    const blocked = await syncMarketingSocialMetrics({
      env:config, now, record:deny, fetch:deny, learn:deny,
      provider:{ name:"metricool", isConfigured:deny, getPostAnalytics:deny },
    });
    assert.equal(blocked.status, "blocked");
    assert.equal(blocked.error, "disabled_by_configuration");
    assert.equal(blocked.recorded,0);
    assert.equal(blocked.learningRecorded,false);
    const scheduler = createMarketingSocialScheduler({ env:config, now, sync:deny, setInterval:deny });
    assert.equal(scheduler.start(),false);
    assert.equal(await scheduler.tick(),false);
  }
  assert.equal(calls,0);
});

test("only new evidence from an independent provider records snapshots and runs learning once", async () => {
  const env = { SOCIAL_ANALYTICS_PROVIDER:"fixture" } as NodeJS.ProcessEnv;
  for (const failed of [false,true]) {
    const ids:string[] = [], learned:string[] = [];
    const snapshots:SocialSnapshot[] = [];
    const provider:SocialAnalyticsProvider = {
      name:"fixture", isConfigured:()=>true,
      getPostAnalytics:async ({accountId,from,to,platform}) => {
        ids.push(accountId);
        assert.equal(platform,"tiktok");
        assert.equal(Date.parse(to)-Date.parse(from),14*86400000);
        if (failed) throw Error("offline fixture");
        return [{provider:"fixture",url:"",postId:accountId,videoId:accountId,publishedAt:to,views:11}];
      }
    };
    const result = await syncMarketingSocialMetrics({
      env, now, provider, record: items => snapshots.push(...items),
      learn: async key => { learned.push(key); },
    });
    assert.deepEqual(ids,getMarketingSocialSyncConfig(env).blogIds);
    assert.equal(result.status,failed ? "blocked" : "completed");
    assert.equal(result.recorded,failed ? 0 : 2);
    assert.equal(snapshots.length,failed ? 0 : 2);
    assert.deepEqual(learned,failed ? [] : ["2026-11-24"]);
    assert.equal(result.learningRecorded,!failed);
  }
});

test("scheduler runs at most once per New York day after the configured time", async () => {
  let clock = new Date("2026-11-24T11:00:00Z"); let runs = 0;
  const s = createMarketingSocialScheduler({ env: { SOCIAL_ANALYTICS_PROVIDER:"fixture" }, now: () => clock, setInterval: () => ({}), log: () => undefined, sync: async () => { runs++; return { status: "completed", brands: 2, recorded: 1, learningRecorded: true, error: null, at: clock.toISOString() }; } });
  assert.equal(await s.tick(), false); // 06:00 NY, before 07:10
  clock = new Date("2026-11-24T13:00:00Z"); assert.equal(await s.tick(), true); assert.equal(await s.tick(), false);
  clock = new Date("2026-11-25T13:00:00Z"); assert.equal(await s.tick(), true); assert.equal(runs, 2);
});

test("execution labels stay for plan/metric-only rows and are role-scoped", () => {
  assert.deepEqual(executionDiagnostics("marketing-cmo", [{ kind: "campaign_metric" }, { kind: "marketing_plan" }]), ["PLANS_NOT_EXECUTION", "COLLECTED_METRICS_ONLY"]);
  assert.deepEqual(executionDiagnostics("marketing-cmo", []), ["PLANS_NOT_EXECUTION", "COLLECTED_METRICS_ONLY"]);
  assert.deepEqual(executionDiagnostics("dropshipping", [{ kind: "product" }]), []);
});
