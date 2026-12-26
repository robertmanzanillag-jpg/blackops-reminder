import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { getClipperLocalNewsMetricoolReadiness, deliverClipperLocalNewsToMetricool } from "../server/clippers-local-news-metricool";
import { createClipperLocalNewsScheduler } from "../server/clippers-local-news-scheduler";
import { reviewedDerivativeReviewHtml } from "../server/clippers-reviewed-derivative-ui";

const env = { CLIPPERS_LOCAL_NEWS_SENDER_ENABLED: "true", CLIPPERS_LOCAL_NEWS_SCHEDULER_ENABLED: "true", METRICOOL_USER_ID: "123456", METRICOOL_USER_TOKEN: "synthetic-placeholder" };
test("manual local-news readiness and delivery deny even explicit opt-in without policy, remote reads or writes", async t => {
  const blocked = t.mock.fn(async ():Promise<never> => { throw Error("unexpected I/O"); });
  t.mock.method(globalThis, "fetch", blocked);
  const options = { env, fetch: blocked, readPolicy: blocked };
  const readiness = await getClipperLocalNewsMetricoolReadiness(options);
  assert.equal(readiness.blocker, "METRICOOL_DISABLED");
  assert.equal(readiness.connected, false);
  const delivery = await deliverClipperLocalNewsToMetricool(options);
  assert.equal(delivery.status, "blocked");
  assert.equal(delivery.reason, "METRICOOL_DISABLED");
  assert.equal(delivery.scheduled, 0);
  assert.equal(blocked.mock.callCount(), 0);
});

test("automatic local-news cycle retains ingestion and skips the entire publishing adapter", async t => {
  const blocked = t.mock.fn(async ():Promise<never> => { throw Error("unexpected I/O"); });
  t.mock.method(globalThis, "fetch", blocked);
  const ingest = t.mock.fn(async () => ({ status: {} } as never));
  const scheduler = createClipperLocalNewsScheduler({
    env, fetch: blocked, deliver: blocked, bootstrap: async () => undefined as never,
    runCycle: ingest, log: () => {},
  });
  assert.equal(await scheduler.runNow(), "completed");
  assert.equal(ingest.mock.callCount(), 1);
  assert.equal(blocked.mock.callCount(), 0);
});

test("review desk keeps private playback only and manual actions cannot request the provider", () => {
  const html = reviewedDerivativeReviewHtml("fixture");
  assert.doesNotMatch(html, /video.src=m.media.url|nativeCopyUrl=isPrivate|static\.metricool\.com|\/reconcile/);
  const read = (file:string) => readFileSync(new URL("../server/"+file+".ts", import.meta.url), "utf8");
  assert.match(read("clippers-reviewed-derivative-routes"), /\/reconcile',[^]*?if\(METRICOOL_DISABLED\)return res.status\(503\)[^]*?deps.reconcile/);
  const routes = read("routes");
  assert.doesNotMatch(routes, /href="https:\/\/app.metricool.com/);
  assert.match(routes, /sync-metricool-analytics[^]*?if \(METRICOOL_DISABLED\) return res.status\(503\)[^]*?await syncMetricoolAnalytics/);
  assert.match(read("clippers-agent"), /if \(METRICOOL_DISABLED\) return \[\];/);
  assert.match(read("clippers-agent"), /const connectedBrands = METRICOOL_DISABLED \? \[\] : options.syncLiveBrands/);
});
