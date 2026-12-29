import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { metricoolPublishingProvider as publisher } from "../server/social-publishing/metricool";
import { resolveSocialPublishingProvider, publishingCapability } from "../server/social-publishing/provider";
import { resolveSocialAnalyticsProvider } from "../server/social-analytics/provider";
import { metricoolAnalyticsProvider as analytics } from "../server/social-analytics/metricool";
import { metricoolScheduled } from "../server/social-hub/metricool-calendar";
import { getMetricoolConfigStatus, buildMetricoolMcpClientConfig } from "../server/metricool-tracking";
import { createMetricoolAnalyticsScheduler, syncMetricoolAnalytics } from "../server/metricool-analytics-sync";
import { createMarketingSocialScheduler, syncMarketingSocialMetrics } from "../server/marketing-social-metrics-sync";

const env = { METRICOOL_USER_TOKEN: "offline-synthetic-fixture", METRICOOL_USER_ID: "123",
  METRICOOL_ANALYTICS_SYNC_ENABLED: "true", MARKETING_SOCIAL_METRICS_SYNC_ENABLED: "true",
  SOCIAL_ANALYTICS_PROVIDER: " Metricool ", SOCIAL_PUBLISHING_PROVIDER: "METRICOOL" };
const now = () => new Date("2026-12-15T22:00:00Z");
test("default and explicit providers, calendar UI, MCP setup and legacy capabilities are closed", () => {
  for (const config of [{}, env]) {
    assert.equal(resolveSocialPublishingProvider(config).reason,"METRICOOL_DISABLED");
    assert.equal(resolveSocialAnalyticsProvider(config).reason,"METRICOOL_DISABLED");
    for (const cap of ["scheduledCalendar","scheduleBlackRoomPost","deliverLocalNews"] as const)
      assert.throws(() => publishingCapability(cap,{env:config}),/METRICOOL_DISABLED/);
  }
  assert.equal(getMetricoolConfigStatus(env).readyForMcp,false);
  assert.deepEqual(buildMetricoolMcpClientConfig(env).mcpServers,{});
  assert.doesNotMatch(readFileSync(new URL("../client/src/pages/social-hub.tsx",import.meta.url),"utf8"),/api\/social-hub\/metricool/);
});
test("direct adapters cannot read or write even with valid-shaped fixtures",async t=>{
  let calls = 0;
  const deny = async ():Promise<never> => { calls++; throw Error("unexpected transport"); };
  t.mock.method(globalThis,"fetch",deny);
  const ctx = {env,fetcher:deny}, accountRef = {providerAccountId:"42",network:"tiktok"};
  const ref = {accountRef,scheduledFor:now().toISOString(),providerPostId:"7"};
  await assert.rejects(publisher.schedulePost(ref as any,ctx),/METRICOOL_DISABLED/);
  await assert.rejects(publisher.getPublication(ref as any,ctx),/METRICOOL_DISABLED/);
  await assert.rejects(publisher.freeSlots({accountRef,day:"2026-12-15"} as any,ctx),/METRICOOL_DISABLED/);
  assert.equal((await publisher.cancel(ref as any)).status,"refused");
  assert.equal(analytics.isConfigured(env),false);
  await assert.rejects(analytics.getPostAnalytics({env,fetch:deny,accountId:"42",platform:"tiktok",from:"2026-12-14",to:"2026-12-15"}),/METRICOOL_DISABLED/);
  assert.equal((await metricoolScheduled(now(),now(),{token:env.METRICOOL_USER_TOKEN,userId:"123",fetcher:deny})).configured,false);
  assert.equal(calls,0);
});
test("startup, catch-up, forced ticks and manual sync cause zero outbound calls or timers",async t=>{
  let calls=0;
  const deny=():never=>{ calls++; throw Error("unexpected side effect"); };
  t.mock.method(globalThis,"fetch",deny);
  const deps={env,now,fetch:deny,setInterval:deny,sync:deny};
  const news=createMetricoolAnalyticsScheduler(deps);
  assert.equal(news.start().started,false);
  assert.equal(await news.runNow(),"skipped");
  const marketing=createMarketingSocialScheduler(deps);
  assert.equal(marketing.start(),false);
  assert.equal(await marketing.tick(),false);
  assert.equal((await syncMetricoolAnalytics(deps)).lastError,"METRICOOL_DISABLED");
  assert.equal((await syncMarketingSocialMetrics(deps)).status,"blocked");
  assert.equal(calls,0);
});

test("social webhooks reject provider domains before POST and forbid redirected requests",async()=>{
  const {assertSocialWebhookAllowed}=await import("../shared/metricool-offline.mjs");
  for(const host of ["metricool.com","APP.Metricool.com.","static.metricool.com","ai.metricool.com:443"])
    assert.throws(()=>assertSocialWebhookAllowed("https://"+host+"/test"),/METRICOOL_DISABLED/);
  assert.doesNotThrow(()=>assertSocialWebhookAllowed("https://example.invalid"));
  const code=readFileSync(new URL("../server/dropshipping-ceo.ts",import.meta.url),"utf8");
  assert.match(code,/assertSocialWebhookAllowed\(config.webhookUrl\);\s+const response = await fetchImpl\(config.webhookUrl, \{\s+redirect: "error"/);
});

test("free worker cannot forward provider opt-ins, upload media or enable destructive cleanup",()=>{
  const code=readFileSync(new URL("../script/clippers-free-local-worker.mjs",import.meta.url),"utf8");
  for (const flag of ["publishingAuthorized","publicMediaUploadAuthorized","executeCleanup"])
    assert.ok(code.includes("const "+flag+" = !METRICOOL_DISABLED && workerEnv."));
});
