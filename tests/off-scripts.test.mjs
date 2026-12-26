import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const env = {
  METRICOOL_USER_TOKEN: "fixture", METRICOOL_USER_ID: "1", GITHUB_ACTIONS: "true",
  CLIPPERS_MAC_METRICOOL_WRITES: "owner_override", CLIPPERS_METRICOOL_AUTOPUBLISH_AUTHORIZED: "true",
  SOCIAL_PUBLISHING_PROVIDER: " Metricool ", SOCIAL_ANALYTICS_PROVIDER: "METRICOOL",
};

test("offline policy blocks adapters, workers and browser flows before any transport", async t => {
  const fetcher = t.mock.method(globalThis, "fetch", () => { throw Error("unexpected transport"); });
  const blocked = { message: "METRICOOL_DISABLED" };
  const publishing = await import("../script/social-publishing/provider.mjs");
  const analytics = await import("../script/social-analytics/provider.mjs");
  const { metricoolWriteRefusal } = await import("../shared/clippers-metricool-writer.mjs");
  for (const config of [{}, env, { CLIPPERS_MAC_METRICOOL_WRITES: "owner_override" }]) {
    assert.equal(metricoolWriteRefusal(1,config), blocked.message);
    for (const resolve of [publishing.resolveSocialPublishingProvider,analytics.resolveSocialAnalyticsProvider]) {
      assert.deepEqual(resolve(config), {name:"metricool",provider:null,reason:blocked.message});
    }
  }
  assert.throws(() => publishing.createPublishingClient({env,fetcher}), blocked);
  assert.throws(() => publishing.publishingCapability("callMetricoolMcp",{env}), blocked);
  const publisher = publishing.createSocialPublisher({env,ctx:{fetcher}});
  for (const name of ["schedulePost","cancel","getPublication","freeSlots"]) {
    assert.equal((await publisher[name]({})).reason,blocked.message);
  }
  const { createPortfolioMetricool } = await import("../script/clippers-portfolio-metricool.mjs");
  assert.throws(() => createPortfolioMetricool({token:"fixture",userId:"1",env,fetcher}),blocked);
  const { metricoolAnalyticsProvider } = await import("../script/social-analytics/metricool.mjs");
  await assert.rejects(metricoolAnalyticsProvider.getPostAnalytics({blogId:"1",env,fetcher}),blocked);
  const adapter = await import("../script/social-publishing/metricool.mjs");
  for (const name of ["callMetricoolMcp","listMetricoolTikTokSchedule","verifyMetricoolSchedule"]) {
    await assert.rejects(adapter[name](fetcher,"fixture","1","1"),blocked);
  }
  await assert.rejects(adapter.findScheduledPublication({row:{},env,fetcher}),blocked);
  for (const name of ["schedulePost","getPublication","freeSlots"]) {
    await assert.rejects(adapter.metricoolPublishingProvider[name]({accountRef:{}},{fetcher,env}),blocked);
  }
  const { runMetricoolAutopilot } = await import("../script/clippers-metricool-autopilot.mjs");
  for (const dryRun of [true,false]) {
    const result=await runMetricoolAutopilot({env,fetch:fetcher,dryRun});
    assert.equal(result.scheduled,0);
    assert.equal(result.reason,blocked.message);
  }
  const native = await import("../script/clippers-native-media-receipts.mjs");
  await assert.rejects(native.verifyMetricoolNativeBytes("https://static.metricool.com/file.mp4","1".repeat(64),10,{fetcher}),blocked);
  await assert.rejects(native.reconcileExternalMetricoolSchedule({env,fetcher}),blocked);
  const orchestra = await import("../script/clippers-orchestra-analytics.mjs");
  await assert.rejects(orchestra.readOnlyAnalyticsFetch(fetcher,new AbortController().signal)("https://app.metricool.com/api/admin/simpleProfiles"),blocked);
  await assert.rejects(orchestra.collectClippersAccountAnalytics({env,fetcher}),blocked);
  const browser = await import("../script/blackroom-metricool-exporter.mjs");
  await assert.rejects(browser.acquireMetricoolExports({context:{newPage:fetcher}}),blocked);
  await assert.rejects(browser.acquireBrandPair({acquire:fetcher}),blocked);
  assert.equal(fetcher.mock.callCount(),0);
});

test("CLI and timer guards precede profile access, upload, spawning, and worker startup", async () => {
  const source = async file => readFile(new URL("../script/"+file,import.meta.url),"utf8");
  assert.match(await source("blackroom-metricool-exporter.mjs"),/function runMetricoolExporter[^\n]+\n\s*assertMetricoolEnabled\(\);\s*const \{ webkit \}/);
  assert.match(await source("blackroom-local-worker.ts"),/function main\(\): Promise<void> \{\s*assertMetricoolEnabled\(\);/);
  assert.match(await source("blackroom-publication-collector.ts"),/Promise<CalendarReceipts> \{\s*if \(METRICOOL_DISABLED\) return/);
  const upload = await source("clippers-upload-metricool-media.ts");
  assert.match(upload,/Promise<boolean> \{\s*if \(METRICOOL_DISABLED\) return false;/);
  assert.match(upload,/if \(METRICOOL_DISABLED\) return \{ status: "blocked", reason: "METRICOOL_DISABLED", uploaded: 0 \};/);
  const control = await source("blackroom-control-server.mjs");
  for (const name of ["syncAutomaticAnalytics","syncMetricoolCsvExports","wakeWorker"]) {
    assert.match(control,new RegExp("function "+name+"\\([^)]*\\) \\{\\s*if \\(METRICOOL_DISABLED\\) return"));
  }
  assert.match(control,/if \(METRICOOL_DISABLED\) \{\s*automaticAnalyticsStatus[^}]+[\s\S]*?else \{\s*setTimeout\(recoverWorker/);
});
