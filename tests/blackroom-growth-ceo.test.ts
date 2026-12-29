import assert from "node:assert/strict";
import test from "node:test";
import {
  BLACKROOM_CEO_MIN_SAMPLES,
  BLACKROOM_CEO_ANALYTICS_LOOKBACK_DAYS,
  BLACKROOM_CEO_ANALYTICS_HISTORY_START_DATE,
  BLACKROOM_CEO_CREATIVE_MIN_SAMPLES,
  allocateBlackRoomCreativeArm,
  buildBlackRoomLearningSlots,
  collectBlackRoomMetricoolAnalytics,
  extractBlackRoomExperimentCohorts,
  extractBlackRoomBestTimes,
  extractBlackRoomMetricSamples,
  extractBlackRoomViewSamples,
  planBlackRoomCreativeLearning,
  planBlackRoomDurationLearning,
  planBlackRoomCampaignPosts,
  planBlackRoomNetworkLearning,
  recommendBlackRoomTimesFromImportedSamples,
  summarizeBlackRoomSnapshotCoverage,
} from "../server/blackroom-growth-ceo";

function minutes(time: string): number {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

test("five-post baseline exploration slots cover overnight, morning, afternoon and night", () => {
  const slots = buildBlackRoomLearningSlots({ dayIndex: 0 });
  assert.equal(slots.length, 5);
  assert.ok(slots.some((slot) => minutes(slot) < 6 * 60));
  assert.ok(slots.some((slot) => minutes(slot) >= 6 * 60 && minutes(slot) < 12 * 60));
  assert.ok(slots.some((slot) => minutes(slot) >= 12 * 60 && minutes(slot) < 18 * 60));
  assert.ok(slots.some((slot) => minutes(slot) >= 18 * 60));
  for (let index = 1; index < slots.length; index += 1) assert.ok(minutes(slots[index]) - minutes(slots[index - 1]) >= 90);
});

test("80/20 allocator exploits only a creative arm with five comparable samples", () => {
  const unproven = allocateBlackRoomCreativeArm({
    seed: "slot-1",
    cohorts: [{ strategy: "instant_drop", samples: 4, medianViews: 500, totalViews: 2_000, lowViewRate: 0 }],
  });
  assert.equal(unproven.mode, "explore");
  const cohorts = [{ strategy: "instant_drop" as const, samples: 5, medianViews: 500, totalViews: 2_500, lowViewRate: 0 }];
  const allocations = Array.from({ length: 100 }, (_, index) => allocateBlackRoomCreativeArm({ seed: `slot-${index}`, cohorts }));
  const explored = allocations.filter((item) => item.mode === "explore").length;
  assert.ok(explored >= 15 && explored <= 25, `expected about 20 exploration slots, got ${explored}`);
  assert.ok(allocations.filter((item) => item.mode === "exploit").every((item) => item.strategy === "instant_drop"));
});

test("24h/72h coverage reports eligibility without inventing historical metric values", () => {
  const coverage = summarizeBlackRoomSnapshotCoverage([
    { publishedAt: "2026-08-20T12:00:00.000Z" },
    { publishedAt: "2026-08-23T12:00:00.000Z" },
    { publishedAt: "2026-08-25T18:00:00.000Z" },
    {},
  ], new Date("2026-08-26T12:00:00.000Z"));
  assert.deepEqual({ available24h: coverage.available24h, available72h: coverage.available72h, missingPublishedAt: coverage.missingPublishedAt },
    { available24h: 2, available72h: 2, missingPublishedAt: 1 });
  assert.match(coverage.limitation, /latest cumulative value/);
});

test("CSV fallback feeds the CEO without Metricool analytics API availability", async () => {
  const imported = {
    tiktok: [
      { id: "tt-1", views: 9, publishedAt: "2026-07-27T03:31:00", durationSeconds: 30 },
      { id: "tt-2", views: 205, publishedAt: "2026-07-28T09:30:00", durationSeconds: 30 },
    ],
    facebook: [
      { id: "fb-1", views: 12, publishedAt: "2026-07-27T14:01:00" },
      { id: "fb-2", views: 100, publishedAt: "2026-07-28T19:05:00" },
    ],
    youtube: [
      { id: "yt-1", views: 63, publishedAt: "2026-07-27T08:02:00" },
      { id: "yt-2", views: 149, publishedAt: "2026-07-28T14:03:00" },
    ],
  };
  const analytics = await collectBlackRoomMetricoolAnalytics({
    fetch: (async () => { throw new Error("MCP unavailable"); }) as typeof fetch,
    importedSamplesByNetwork: imported,
    now: new Date("2026-07-30T12:00:00.000Z"),
  });
  assert.equal(analytics.sampleCount, 6);
  assert.equal(analytics.comparableSampleCount, 0);
  assert.deepEqual(analytics.networkSamples, { tiktok: 2, facebook: 2, youtube: 2 });
  assert.deepEqual(analytics.importedSamplesByNetwork, { tiktok: 2, facebook: 2, youtube: 2 });
  assert.equal(analytics.tiktokMedianViews, 0);
  assert.deepEqual(analytics.attributedSamplesByNetwork, { tiktok: 0, facebook: 0, youtube: 0 });
  assert.deepEqual(analytics.recommendedTimes, []);
  assert.equal(analytics.verifiedLearning?.tiktok.status, "missing");
  assert.match(analytics.reason, /puente CSV local aportó 6 resultados sin usar IA ni API pagada/);
});

test("CSV time recommendations rank high-view publishing buckets deterministically", () => {
  assert.deepEqual(recommendBlackRoomTimesFromImportedSamples([
    { id: "a", views: 10, publishedAt: "2026-07-27T03:31:00" },
    { id: "b", views: 200, publishedAt: "2026-07-28T09:29:00" },
    { id: "c", views: 100, publishedAt: "2026-07-29T09:31:00" },
  ]), ["09:30", "03:30"]);
});

// Offline CEO contract. Even convincing cached provider responses must not
// trigger catalog, pagination, best-time, connector or retry requests.
type LocalSamples = Record<string, Array<{id:string; views:number}>>;
const samples = (n:number) => Array.from({length:n},(_,i)=>({id:"post-"+i,views:i+1}));
async function localOnly(importedSamplesByNetwork:LocalSamples) {
  let calls=0;
  const options={
    now:new Date("2026-07-22T12:00:00Z"),
    env:{ METRICOOL_USER_TOKEN:"fixture", METRICOOL_USER_ID:"1" } as NodeJS.ProcessEnv,
    fetch:async () => { calls++; throw Error("unexpected transport"); },
  };
  await assert.rejects(collectBlackRoomMetricoolAnalytics(options), /METRICOOL_DISABLED/);
  const report=await collectBlackRoomMetricoolAnalytics({...options,importedSamplesByNetwork});
  assert.equal(calls,0);
  assert.equal(report.comparableSampleCount,0);
  assert.deepEqual(report.historyRequestsByNetwork,{tiktok:0,facebook:0,youtube:0});
  assert.deepEqual(report.historyCompleteByNetwork,{tiktok:false,facebook:false,youtube:false});
  assert.equal(report.confidence,"collecting");
  return report;
}

test("local samples preserve per-network totals without discovery or best-time requests",async()=>{
  const report=await localOnly({tiktok:samples(3),facebook:samples(2),youtube:samples(4)});
  assert.equal(report.sampleCount,9);
  assert.deepEqual(report.networkSamples,{tiktok:3,facebook:2,youtube:4});
  assert.deepEqual(report.recommendedTimes,[]);
  assert.deepEqual(report.recommendedTimesByNetwork,{});
  assert.deepEqual(report.networkDailyTargets,{tiktok:5,facebook:5,youtube:5});
  assert.equal(report.historyStartDate,BLACKROOM_CEO_ANALYTICS_HISTORY_START_DATE);
  assert.equal(BLACKROOM_CEO_ANALYTICS_LOOKBACK_DAYS,30);
});
test("post counts remain distinct between networks without connector queries",async()=>{
  const report=await localOnly({tiktok:samples(1),facebook:samples(1),youtube:samples(1)});
  assert.equal(report.sampleCount,3);
  assert.deepEqual(report.attributedSamplesByNetwork,{tiktok:0,facebook:0,youtube:0});
  assert.deepEqual(report.recommendedTimes,[]);
});
test("aggregate date rows cannot count as posts without an identity",()=>{
  assert.equal(extractBlackRoomMetricSamples([{date:"2026-07-22",views:88}]),0);
  assert.equal(extractBlackRoomMetricSamples([{id:"video",views:88}]),1);
});
test("equal dates never merge distinct local post identities",async()=>{
  const records=samples(2).map(row=>({...row,publishedAt:"2026-07-21T09:30:00Z"}));
  assert.equal((await localOnly({tiktok:records})).sampleCount,2);
});
test("unpaired timelines do not create posts",()=>{
  assert.deepEqual(extractBlackRoomViewSamples([{id:"one"},{date:"2026-07-21",views:99}]),[]);
});
test("overlapping local pages deduplicate by post id",async()=>{
  const report=await localOnly({facebook:[...samples(50),...samples(60)]});
  assert.equal(report.networkSamples?.facebook,60);
  assert.equal(report.importedSamplesByNetwork?.facebook,110);
});
test("repeated pages never imply full history",async()=>{
  const report=await localOnly({youtube:[...samples(20),...samples(20)]});
  assert.equal(report.networkSamples?.youtube,20);
  assert.equal(report.historyCompleteByNetwork?.youtube,false);
  assert.match(report.reason,/Historial importado parcialmente/);
});
test("an available-metrics catalog is not evidence of published posts",async()=>{
  let calls=0;
  const catalog={tools:[{name:"get_metrics",inputSchema:{}}]};
  assert.equal(extractBlackRoomMetricSamples(catalog),0);
  await assert.rejects(collectBlackRoomMetricoolAnalytics({env:{},fetch:async()=>{
    calls++;return Response.json(catalog);
  }}),/METRICOOL_DISABLED/);
  assert.equal(calls,0);
});
test("local history remains bounded without date-range split requests",async()=>{
  const report=await localOnly({facebook:samples(10005)});
  assert.equal(report.importedSamplesByNetwork?.facebook,10000);
  assert.equal(report.networkSamples?.facebook,10000);
});
test("a missing network does not cause a remote retry for a shorter window",async()=>{
  const report=await localOnly({tiktok:samples(1)});
  assert.equal(report.networkErrors?.youtube,"METRICOOL_DISABLED");
  assert.equal(report.networkErrors?.facebook,"METRICOOL_DISABLED");
  assert.equal(report.sampleCount,1);
});
test("local Facebook and YouTube samples survive missing TikTok input",async()=>{
  const report=await localOnly({facebook:samples(4),youtube:samples(3)});
  assert.equal(report.sampleCount,7);
  assert.deepEqual(report.networkSamples,{tiktok:0,facebook:4,youtube:3});
  assert.equal(report.networkErrors?.tiktok,"METRICOOL_DISABLED");
});

test("reports raw per-network metrics but does not learn before attribution", async () => {
  const samples = Array.from({ length: BLACKROOM_CEO_MIN_SAMPLES }, (_, index) => ({
    id: `yt-${index}`, views: 100 + index, engagementRate: 0.08,
    completionRate: 0.55, averageWatchSeconds: 22,
  }));
  const analytics = await collectBlackRoomMetricoolAnalytics({
    fetch: async () => { throw new Error("Metricool temporarily unavailable"); },
    importedSamplesByNetwork: { youtube: samples },
  });
  assert.equal(analytics.confidence, "collecting");
  assert.deepEqual(analytics.networkConfidence, { tiktok: "collecting", facebook: "collecting", youtube: "collecting" });
  assert.equal(analytics.networkEngagementRate?.youtube, 0.08);
  assert.equal(analytics.networkCompletionRate?.youtube, 0.55);
  assert.equal(analytics.networkAverageWatchSeconds?.youtube, 22);
  assert.deepEqual(analytics.attributedSamplesByNetwork, { tiktok: 0, facebook: 0, youtube: 0 });
});

test("all unmatched metrics stay collecting at five per day without a creative winner", async () => {
  const samples = Object.fromEntries((["tiktok", "facebook", "youtube"] as const).map((network) => [
    network, Array.from({ length: 21 }, (_, index) => ({ id: `${network}-${index}`, views: 1_000 + index })),
  ]));
  const analytics = await collectBlackRoomMetricoolAnalytics({
    fetch: async () => { throw new Error("offline"); },
    importedSamplesByNetwork: samples,
    previous: { creativeStrategy: "drop_first", creativeStrategyVersion: 0 },
  });
  assert.equal(analytics.sampleCount, 63);
  assert.equal(analytics.comparableSampleCount, 0);
  assert.equal(analytics.confidence, "collecting");
  assert.deepEqual(analytics.networkDailyTargets, { tiktok: 5, facebook: 5, youtube: 5 });
  assert.equal(analytics.creativeStrategy, "drop_first");
  assert.equal(analytics.creativeStrategyVersion, 0);
  assert.ok(analytics.creativePerformance?.every((cohort) => cohort.samples === 0));
});

test("partial attribution decisions ignore unmatched low-view rows", async () => {
  const tiktok = [100, 110, 120, 130, 140].map((views, index) => ({ id: `matched-${index}`, views }))
    .concat([1, 1, 1, 1, 1].map((views, index) => ({ id: `unmatched-${index}`, views })));
  const experiments = Array.from({ length: 5 }, (_, index) => ({
    metricoolId: `matched-${index}`, reservationId: `r-${index}`, network: "tiktok",
    creativeStrategy: "instant_drop" as const, durationSeconds: 30, format: "vertical" as const,
    language: "en" as const, slot: `0${index}:00`, publishedAt: `2026-08-20T0${index}:00:00`,
  }));
  const analytics = await collectBlackRoomMetricoolAnalytics({
    fetch: async () => { throw new Error("offline"); },
    importedSamplesByNetwork: { tiktok }, publicationExperiments: experiments,
    previous: { creativeStrategy: "instant_drop", creativeStrategyVersion: 0 },
  });
  assert.equal(analytics.networkSamples.tiktok, 10);
  assert.equal(analytics.attributedSamplesByNetwork?.tiktok, 5);
  assert.equal(analytics.tiktokMedianViews, 120);
  assert.equal(analytics.tiktokLowViewRate, 0);
  assert.equal(analytics.creativeStrategy, "drop_first");
  assert.equal(analytics.verifiedLearning?.tiktok.winner, null);
  assert.equal(analytics.creativePerformance?.find((cohort) => cohort.strategy === "instant_drop")?.samples, 5);
});

test("campaign health treats an exact zero low-view rate as healthy", () => {
  assert.equal(planBlackRoomCampaignPosts({
    dayIndex: 2,
    analytics: {
      sampleCount: 63, comparableSampleCount: 21,
      networkMedianViews: { tiktok: 100, facebook: 90, youtube: 5 },
      networkLowViewRate: { tiktok: 0, facebook: 0, youtube: 1 },
    },
  }), 7);
});

test("CEO keeps the baseline when imported samples are not comparable across all networks", () => {
  const analytics = {
    sampleCount: 21,
    comparableSampleCount: 0,
    networkMedianViews: { tiktok: 0, facebook: 100, youtube: 100 },
    networkLowViewRate: { tiktok: 0, facebook: 0.1, youtube: 0.1 },
  };
  assert.equal(planBlackRoomCampaignPosts({ dayIndex: 2, analytics }), 5);
  assert.deepEqual(
    buildBlackRoomLearningSlots({ dayIndex: 0, sampleCount: analytics.comparableSampleCount, recommendedTimes: ["12:34"] }),
    buildBlackRoomLearningSlots({ dayIndex: 0 }),
  );
});

test("CEO does not optimize times before the minimum comparable sample", () => {
  const collecting = buildBlackRoomLearningSlots({ dayIndex: 0, sampleCount: BLACKROOM_CEO_MIN_SAMPLES - 1, recommendedTimes: ["12:34"] });
  const baseline = buildBlackRoomLearningSlots({ dayIndex: 0 });
  assert.deepEqual(collecting, baseline);
});

test("CEO keeps per-network targets at five until comparable evidence exists", () => {
  const result = planBlackRoomNetworkLearning({
    viewsByNetwork: {
      tiktok: [1, 2, 3, 4, 5, 6],
      facebook: [50, 80, 100, 120, 150],
      youtube: [20, 30, 40, 60, 80],
    },
  });
  assert.deepEqual(result.networkDailyTargets, { tiktok: 5, facebook: 5, youtube: 5 });
  assert.equal(result.networkMedianViews.tiktok, 3.5);
  assert.equal(result.networkLowViewRate.tiktok, 1);
});

test("CEO uses five as the baseline and only schedules two controlled seven-post days", () => {
  const analytics = {
    sampleCount: BLACKROOM_CEO_MIN_SAMPLES,
    networkMedianViews: { tiktok: 5, facebook: 100, youtube: 80 },
    networkLowViewRate: { tiktok: 0.8, facebook: 0.1, youtube: 0.2 },
  };
  assert.equal(planBlackRoomCampaignPosts({ dayIndex: 0, analytics }), 5);
  assert.equal(planBlackRoomCampaignPosts({ dayIndex: 2, analytics }), 7);
  assert.equal(planBlackRoomCampaignPosts({ dayIndex: 9, analytics }), 7);
  assert.equal(planBlackRoomCampaignPosts({ dayIndex: 10, analytics }), 5);
  assert.equal(planBlackRoomCampaignPosts({ dayIndex: 2, analytics: { ...analytics, sampleCount: 20 } }), 5);
});


test("CEO changes at most two slots after 21 samples and preserves circular spacing", () => {
  const baseline = buildBlackRoomLearningSlots({ dayIndex: 0 });
  const learned = buildBlackRoomLearningSlots({
    dayIndex: 0,
    sampleCount: BLACKROOM_CEO_MIN_SAMPLES,
    recommendedTimes: ["01:15", "12:00", "19:00", "23:00"],
  });
  assert.ok(learned.filter((slot) => !baseline.includes(slot)).length <= 2);
  const values = learned.map(minutes);
  const gaps = values.map((value, index) => index === values.length - 1 ? 1440 - value + values[0] : values[index + 1] - value);
  assert.ok(gaps.every((gap) => gap >= 90));
});

test("Metricool payload extraction deduplicates posts and ranks best times", () => {
  assert.equal(extractBlackRoomMetricSamples({ posts: [
    { id: "a", views: 3 }, { id: "a", views: 3 }, { postId: "b", impressions: 20 }, { id: "c" },
  ] }), 2);
  assert.deepEqual(extractBlackRoomBestTimes({ data: [
    { time: "18:30", score: 0.8 }, { hour: 2, score: 0.4 }, { time: "12:15", score: 0.9 },
  ] }), ["12:15", "18:30", "02:00"]);
});

test("CEO waits for enough TikTok evidence before changing creative technique", () => {
  const result = planBlackRoomCreativeLearning({
    views: Array(BLACKROOM_CEO_CREATIVE_MIN_SAMPLES - 1).fill(3),
    now: new Date("2026-07-22T12:00:00.000Z"),
  });
  assert.equal(result.creativeStrategy, "drop_first");
  assert.equal(result.creativeStrategyVersion, 0);
});

test("CEO rotates technique only after a fresh low-performing sample window", () => {
  const now = new Date("2026-07-22T12:00:00.000Z");
  const first = planBlackRoomCreativeLearning({ views: [2, 3, 4, 5, 6], now });
  assert.equal(first.creativeStrategy, "instant_drop");
  assert.equal(first.creativeStrategyVersion, 1);
  assert.equal(first.creativeStrategySampleBaseline, 5);

  const tooSoon = planBlackRoomCreativeLearning({ views: [2, 3, 4, 5, 6, 7], previous: first, now });
  assert.equal(tooSoon.creativeStrategy, "instant_drop");

  const next = planBlackRoomCreativeLearning({ views: [2, 3, 4, 5, 6, 7, 8, 9], previous: first, now });
  assert.equal(next.creativeStrategy, "build_then_drop");
  assert.equal(next.creativeStrategyVersion, 2);
});

test("CEO recognizes new TikTok posts even when the rolling window keeps the same size", () => {
  const now = new Date("2026-07-22T12:00:00.000Z");
  const first = planBlackRoomCreativeLearning({
    views: [2, 3, 4, 5, 6], postIds: ["p1", "p2", "p3", "p4", "p5"], now,
  });
  const next = planBlackRoomCreativeLearning({
    views: [4, 5, 6, 7, 8], postIds: ["p3", "p4", "p5", "p6", "p7"], previous: first, now,
  });
  assert.equal(next.creativeStrategy, "instant_drop");
  const rotated = planBlackRoomCreativeLearning({
    views: [5, 6, 7, 8, 9], postIds: ["p4", "p5", "p6", "p7", "p8"], previous: first, now,
  });
  assert.equal(rotated.creativeStrategy, "build_then_drop");
  assert.equal(rotated.creativeStrategyVersion, 2);
});

test("CEO keeps the current technique when its new cohort performs well", () => {
  const now = new Date("2026-07-22T12:00:00.000Z");
  const first = planBlackRoomCreativeLearning({
    views: [2, 3, 4, 5, 6], postIds: ["old1", "old2", "old3", "old4", "old5"], now,
  });
  const improved = planBlackRoomCreativeLearning({
    views: [2, 3, 4, 5, 6, 100, 100, 100],
    postIds: ["old1", "old2", "old3", "old4", "old5", "new1", "new2", "new3"],
    previous: first,
    now,
  });
  assert.equal(improved.creativeStrategy, "instant_drop");
  assert.equal(improved.creativeStrategyVersion, 1);
  assert.equal(improved.tiktokMedianViews, 100);
  assert.equal(improved.tiktokLowViewRate, 0);
});

test("TikTok view extraction deduplicates posts and ignores missing metrics", () => {
  assert.deepEqual(extractBlackRoomViewSamples({ posts: [
    { id: "a", views: 3 }, { id: "a", views: 7 }, { postId: "b", viewCount: 12 }, { id: "c", impressions: 99 },
  ] }), [7, 12]);
});

test("maps publication receipts to creative and duration cohorts", () => {
  const result = extractBlackRoomExperimentCohorts([
    { id: "tt-1", views: 120 }, { id: "tt-2", views: 30 },
  ], [
    { metricoolId: "tt-1", reservationId: "r1", network: "tiktok", creativeStrategy: "instant_drop", durationSeconds: 30, format: "vertical", language: "en", slot: "18:00", publishedAt: "2026-07-22T18:00:00", dj: "DJ A", sourceVideoId: "video-a" },
    { metricoolId: "tt-2", reservationId: "r2", network: "tiktok", creativeStrategy: "build_then_drop", durationSeconds: 60, format: "vertical", language: "es", slot: "19:30", publishedAt: "2026-07-22T19:30:00", dj: "DJ B", sourceVideoId: "video-b" },
  ], "tiktok");
  assert.deepEqual(result.viewsByStrategy, { instant_drop: [120], build_then_drop: [30] });
  assert.deepEqual(result.viewsByDuration, { "30": [120], "60": [30] });
  assert.deepEqual(result.viewsByDj, { "DJ A": [120], "DJ B": [30] });
  assert.deepEqual(result.viewsBySourceVideo, { "video-a": [120], "video-b": [30] });
  assert.deepEqual(result.viewsByFormat, { vertical: [120, 30] });
  assert.deepEqual(result.viewsByLanguage, { en: [120], es: [30] });
  assert.deepEqual(result.viewsBySlot, { "18:00": [120], "19:30": [30] });
  assert.deepEqual(result.attribution, {
    totalRecords: 2, matchedRecords: 2, exactMatches: 2, fallbackMatches: 0, unmatchedRecords: 0, matchRate: 1,
  });
});

test("matches platform URL aliases to the exact Metricool publication experiment", () => {
  const result = extractBlackRoomExperimentCohorts([
    { id: "https://www.tiktok.com/@blackroom/video/7488123456789?lang=en", views: 240 },
    { id: "unrelated-post", views: 12 },
  ], [{
    metricoolId: "7488123456789", reservationId: "r-url", network: "tiktok", creativeStrategy: "instant_drop",
    durationSeconds: 30, format: "vertical", language: "es", slot: "02:30", publishedAt: "2026-07-22T02:30:00",
    dj: "DJ URL", sourceVideoId: "source-url",
  }], "tiktok");
  assert.deepEqual(result.viewsByDj, { "DJ URL": [240] });
  assert.deepEqual(result.viewsBySourceVideo, { "source-url": [240] });
  assert.deepEqual(result.viewsBySlot, { "02:30": [240] });
  assert.equal(result.attribution.exactMatches, 1);
  assert.equal(result.attribution.unmatchedRecords, 1);
  assert.equal(result.attribution.matchRate, 0.5);
});

test("maps CSV URL samples by unique publication minute when receipt ids differ", () => {
  const result = extractBlackRoomExperimentCohorts([
    { id: "https://tiktok.example/video/1", views: 75, publishedAt: "2026-07-22T18:00:00", durationSeconds: 30 },
  ], [{
    metricoolId: "metricool-991", reservationId: "r1", network: "tiktok", creativeStrategy: "instant_drop",
    durationSeconds: 30, format: "vertical", language: "en", slot: "18:00", publishedAt: "2026-07-22T18:00:00",
  }], "tiktok");
  assert.deepEqual(result.viewsByStrategy, { instant_drop: [75] });
  assert.deepEqual(result.viewsByDuration, { "30": [75] });
});

test("does not count direct Metricool and CSV aliases as two experiments", () => {
  const result = extractBlackRoomExperimentCohorts([
    { id: "metricool-991", views: 80 },
    { id: "https://tiktok.example/video/1", views: 75, publishedAt: "2026-07-22T18:00:00", durationSeconds: 30 },
  ], [{
    metricoolId: "metricool-991", reservationId: "r1", network: "tiktok", creativeStrategy: "instant_drop",
    durationSeconds: 30, format: "vertical", language: "en", slot: "18:00", publishedAt: "2026-07-22T18:00:00",
  }], "tiktok");
  assert.deepEqual(result.viewsByStrategy, { instant_drop: [80] });
  assert.deepEqual(result.viewsByDuration, { "30": [80] });
  assert.equal(result.attribution.matchedRecords, 1);
  assert.equal(result.attribution.exactMatches, 1);
  assert.equal(result.attribution.fallbackMatches, 0);
  assert.equal(result.attribution.unmatchedRecords, 0);
  assert.equal(result.attribution.matchRate, 1);
});

test("CEO selects the best proven creative cohort", () => {
  const result = planBlackRoomCreativeLearning({
    views: [120, 130, 140], postIds: ["p1", "p2", "p3"],
    viewsByStrategy: {
      drop_first: [5, 6, 7, 8, 9], instant_drop: [80, 90, 100, 110, 120], build_then_drop: [20, 22, 24, 26, 28],
    },
    now: new Date("2026-07-22T12:00:00.000Z"),
  });
  assert.equal(result.creativeStrategy, "instant_drop");
  assert.equal(result.creativePerformance?.find((cohort) => cohort.strategy === "instant_drop")?.medianViews, 100);
});

test("CEO rotates away from a poor technique when it is the only proven cohort", () => {
  const result = planBlackRoomCreativeLearning({
    views: [2, 3, 4, 5, 6], postIds: ["p1", "p2", "p3", "p4", "p5"],
    viewsByStrategy: { drop_first: [2, 3, 4, 5, 6] },
    now: new Date("2026-07-22T12:00:00.000Z"),
  });
  assert.equal(result.creativeStrategy, "instant_drop");
  assert.equal(result.creativeStrategyVersion, 1);
});

test("CEO ranks duration cohorts only after comparable evidence", () => {
  const result = planBlackRoomDurationLearning({ viewsByDuration: {
    "15": [20, 22, 24, 26, 28], "30": [100, 110, 120, 130, 140], "60": [40, 45],
  } });
  assert.equal(result.preferredDurations[0], 30);
  assert.equal(result.durationPerformance.find((cohort) => cohort.durationSeconds === 30)?.medianViews, 120);
});
