import test from "node:test";
import assert from "node:assert/strict";
import { resolveSocialAnalyticsProvider } from "../script/social-analytics/provider.mjs";
import { metricoolAnalyticsProvider, parseMetricoolPostAnalytics } from "../script/social-analytics/metricool.mjs";

test("default is blocked, unknown provider resolves to null with a reason", () => {
  assert.equal(resolveSocialAnalyticsProvider({}).reason, "METRICOOL_DISABLED");
  const r = resolveSocialAnalyticsProvider({ SOCIAL_ANALYTICS_PROVIDER: "Bogus" });
  assert.equal(r.provider, null); assert.equal(r.reason, "unknown_social_analytics_provider:bogus");
  assert.equal(resolveSocialAnalyticsProvider({ SOCIAL_ANALYTICS_PROVIDER: "toString" }).provider, null);
});

test("metricool adapter blocks REST but stored data still parses", async () => {
  let calls = 0;
  const fetcher = async () => { calls++; throw Error("unexpected transport"); };
  await assert.rejects(metricoolAnalyticsProvider.getPostAnalytics({blogId:"123",fetcher,env:{}}), /METRICOOL_DISABLED/);
  assert.equal(calls, 0);
  const posts = parseMetricoolPostAnalytics({data:[{ shareUrl: "https://www.tiktok.com/@a/video/123", views: 9, likes: 2 }]});
  assert.deepEqual(Object.keys(posts[0]).sort(), ["comments", "completionRate", "likes", "provider", "postId", "publishedAt", "shares", "url", "videoId", "views", "text", "durationSec"].sort());
  assert.equal(posts[0].provider, "metricool"); assert.equal(posts[0].videoId, "123"); assert.equal(posts[0].views, 9);
  assert.deepEqual(parseMetricoolPostAnalytics("garbage"), []);
});
