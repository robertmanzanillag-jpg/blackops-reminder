import assert from 'node:assert/strict';
import test from 'node:test';
import { metricoolWriteRefusal, cloudOwnedBrands, isCloudRuntime, DEFAULT_CLOUD_OWNED_BRANDS } from '../shared/clippers-metricool-writer.mjs';
import { createPortfolioMetricool } from '../script/clippers-portfolio-metricool.mjs';
import { createMacLedgerGuard } from '../script/clippers-mac-ledger-guard.mjs';
import { buildPublicationSchedule, marketplaceLaneQuota } from '../script/clippers-metricool-autopilot.mjs';

const MEMES = { brandId: 6431685, network: 'tiktok', account: 'streamersus' };

test('offline policy takes precedence over Mac overrides, custom lists and cloud flags', () => {
  assert.deepEqual([...cloudOwnedBrands({})].sort(), [...DEFAULT_CLOUD_OWNED_BRANDS].sort());
  assert.deepEqual([...cloudOwnedBrands({ CLIPPERS_CLOUD_OWNED_BRANDS: 'garbage' })], DEFAULT_CLOUD_OWNED_BRANDS);
  assert.deepEqual([...cloudOwnedBrands({ CLIPPERS_CLOUD_OWNED_BRANDS: 'none' })], []);
  assert.deepEqual([...cloudOwnedBrands({ CLIPPERS_CLOUD_OWNED_BRANDS: '6431685' })], [6431685]);
  assert.equal(isCloudRuntime({ GITHUB_ACTIONS: 'false' }), false);
  for (const id of [...DEFAULT_CLOUD_OWNED_BRANDS, undefined, 1234]) {
    for (const env of [{}, {GITHUB_ACTIONS:'true'}, {CLIPPERS_RUNTIME:'cloud'},
      {CLIPPERS_MAC_METRICOOL_WRITES:'owner_override'}, {CLIPPERS_CLOUD_OWNED_BRANDS:'none'},
      {CLIPPERS_CLOUD_OWNED_BRANDS:'6431685'}, {CLIPPERS_CLOUD_OWNED_BRANDS:'garbage'}]) {
      assert.equal(metricoolWriteRefusal(id,env), 'METRICOOL_DISABLED');
    }
  }
});

test('portfolio refuses even to create a client for drafts, in cloud or on Mac', () => {
  let calls = 0;
  for (const env of [{}, {GITHUB_ACTIONS:'true'}]) {
    assert.throws(() => createPortfolioMetricool({ token:'fixture-token', userId:'1', env,
      fetcher:async () => { calls++; throw Error('unexpected transport'); } }), /^Error: METRICOOL_DISABLED$/);
  }
  assert.equal(calls,0);
});

test('Mac ledger guard refuses cloud-owned brands before any ledger or calendar I/O', async () => {
  let calendar = 0;
  const guard = createMacLedgerGuard({ env: {}, workspaceRoot: '/nonexistent-clippers', metricool: { crossAccountPreflight: async () => { calendar++; return { ok: true }; } } });
  const r = await guard.reserve(MEMES, { id: 'a', sourceUrl: 'https://youtu.be/aaaaaaaaaaa', mediaSha256: 'a'.repeat(64), caption: 'the clip of the day and the best' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'METRICOOL_DISABLED');
  assert.equal(calendar, 0);
});

test('marketplace lane quota: never fills the brand day, shares the cap of 5 with other writers', () => {
  assert.equal(marketplaceLaneQuota({}), 2);
  assert.equal(marketplaceLaneQuota({ CLIPPERS_MARKETPLACE_LANE_DAILY_QUOTA: '3' }), 3);
  assert.equal(marketplaceLaneQuota({ CLIPPERS_MARKETPLACE_LANE_DAILY_QUOTA: '9' }), 2);
  const now = new Date('2026-11-20T05:00:00.000Z');
  const rows = buildPublicationSchedule(now, 5, { dailyLimit: 5, laneDailyQuota: 2 });
  const perDay = rows.reduce((m, r) => m.set(r.slice(0, 10), (m.get(r.slice(0, 10)) || 0) + 1), new Map());
  assert.ok([...perDay.values()].every(n => n <= 2));
  // Streamer publisher already holds 4 posts today -> this lane gets 1 today, rest spills to later days.
  const shared = buildPublicationSchedule(now, 2, { dailyLimit: 5, laneDailyQuota: 2, existingDailyCounts: { '2026-11-20': 4 } });
  assert.equal(shared.filter(r => r.startsWith('2026-11-20')).length, 1);
  assert.deepEqual(buildPublicationSchedule(now, 3, { dailyLimit: 5, laneDailyQuota: 0 }), [], 'quota 0 terminates');
});
