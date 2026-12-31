import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildCreditCaption } from '../shared/clippers-streamer-policy.mjs';
import { STREAMER_STATE_NAMESPACE } from '../script/clippers-streamer-discovery.mjs';
import { runCloudPublisher, cloudPublishConfig } from '../script/clippers-streamer-cloud-worker.mjs';
import { createStreamerHub, hubAccountFor } from '../script/clippers-streamer-hub.mjs';

const NOW = Date.parse('2026-12-31T15:00:00Z');
const MEMES = { network: 'tiktok', accountId: 'open-1', label: '@streamersus' };
const BLACKROOM = { network: 'tiktok', accountId: 'open-9', label: '@blackroom.clipss' };
const ENV = { CLIPPERS_STREAMER_HUB_PUBLISH_ENABLED: 'true', CLIPPERS_AUTO_APPROVE_ENABLED: 'true' };
const clip = (id, extra = {}) => { const base = { handle: 'someone', platform: 'twitch', sourceUrl: `https://clips.twitch.tv/${id}`, title: `Moment ${id}` };
  return { ...base, id: `twitch-clip:${id}`, kind: 'clip', creatorKey: 'twitch:100', language: 'en', durationSec: 30, views: 9000, score: 4,
    publishedAt: new Date(NOW - 2 * 3600_000 - id.charCodeAt(0) * 120_000).toISOString(), observedAt: new Date(NOW).toISOString(), clipPolicy: { status: 'allowed_unless_prohibited' },
    download: { mode: 'needs_local_download' }, approval: { status: 'pending', pendingActionId: `pa-${id}` }, caption: buildCreditCaption(base), ...extra }; };

function world({ accounts = [MEMES, BLACKROOM], candidates = [clip('a')], posts = [], preapproved = true, policy = 'allowed_unless_prohibited', failPost = false } = {}) {
  const w = { now: NOW, posts, uploads: 0, cleaned: [], writes: 0, downloads: [] };
  const data = new Map([[STREAMER_STATE_NAMESPACE('o'), JSON.stringify({ version: 1, updatedAt: null, lastRun: null, takedowns: [], signals: [], candidates, sourceAuthorizations: {},
    creators: { 'twitch:100': { key: 'twitch:100', platform: 'twitch', handle: 'someone', creatorGroupId: null, policy: { status: policy, source: 'channel_description_checked' } } } })]]);
  w.store = { read: async k => data.get(k) ?? null, transact: async (k, f) => { w.writes++; const v = await f(data.get(k) ?? null); data.set(k, v); return v; } };
  w.state = () => JSON.parse(data.get(STREAMER_STATE_NAMESPACE('o')));
  const statuses = new Map(candidates.map(c => [c.approval.pendingActionId, c.approval.status]));
  w.statuses = statuses;
  w.approvals = { statuses: async () => new Map(statuses), autoApprove: async (o, id) => { statuses.set(id, 'approved'); return true; }, markExecuted: async (o, id) => { statuses.set(id, 'executed'); } };
  const json = body => ({ ok: true, status: 200, json: async () => structuredClone(body) });
  w.fetch = async (url, init = {}) => {
    const p = new URL(url).pathname;
    if (p === '/social-hub-agent/accounts') return json(accounts);
    if (p === '/social-hub-agent/media') return json({ url: `https://hub.example/social-hub-media/${++w.uploads}.mp4`, kind: 'video' });
    if (p === '/social-hub-agent/media/cleanup') { w.cleaned.push(JSON.parse(init.body).postId); return json({ removed: 1 }); }
    if (p.startsWith('/social-hub-media/')) return { ok: true, status: 206 };
    if (p === '/social-hub-agent/posts' && init.method === 'POST') {
      const row = { ...JSON.parse(init.body), id: `h${w.posts.length + 1}`, status: preapproved ? 'scheduled' : 'pending_approval', results: [] };
      w.posts.push(row);
      if (failPost) throw new Error('socket closed');
      return json(row);
    }
    if (p === '/social-hub-agent/posts') return json(w.posts);
    throw new Error(`unexpected ${p}`);
  };
  w.hub = () => createStreamerHub({ url: 'https://hub.example', token: 't'.repeat(40), fetch: w.fetch, now: () => w.now });
  w.run = async (env = ENV) => {
    const hub = w.hub(), blockers = await hub.ready(cloudPublishConfig(env).destinations, { tiktokAudited: true });
    const out = await runCloudPublisher({ env, now: w.now, clock: () => w.now, owner: 'o', store: w.store, approvals: w.approvals, hub, fetch: w.fetch,
      makeDir: () => mkdtemp(path.join(tmpdir(), 'hub-test-')),
      download: async ({ candidate, workDir }) => { w.downloads.push(candidate.id); return { file: path.join(workDir, 's.mp4'), cut: { start: 0, duration: 30 } }; },
      render: async ({ workDir }) => { const file = path.join(workDir, 'r.mp4'); await writeFile(file, 'x'); return { file, sha256: String(w.downloads.length).repeat(64), durationSec: 30, sizeBytes: 1 }; } });
    return { ...out, blockers };
  };
  return w;
}

test('only exact clipper accounts match; TikTok waits for the audit', async () => {
  const [memes, sports] = cloudPublishConfig({}).destinations;
  assert.equal(hubAccountFor(memes, [BLACKROOM, { network: 'tiktok', accountId: 'z', label: 'streamersus' }]), null);
  assert.equal(hubAccountFor(memes, [BLACKROOM, MEMES]).accountId, 'open-1');
  const [page] = cloudPublishConfig({ CLIPPERS_STREAMER_CLOUD_DESTINATIONS: '6591612:facebook:1193011863901514' }).destinations;
  assert.equal(hubAccountFor(page, [{ network: 'facebook', accountId: '1290355464151585', label: 'Black Room' }]), null);
  const hub = world().hub();
  assert.deepEqual(await hub.ready([memes, sports]), ['tiktok_audit_pending:6431685:tiktok:streamersus', 'account_not_connected:6431687:tiktok:streamersclipusa']);
  assert.equal(hub.destinations.length, 0);
});

test('no connected account: nothing is approved, downloaded or written', async () => {
  const w = world({ accounts: [BLACKROOM] });
  assert.equal((await w.run()).report.status, 'hub_not_ready');
  assert.equal(w.writes + w.uploads + w.posts.length + w.downloads.length, 0);
  assert.equal(w.statuses.get('pa-a'), 'pending');
});

test('a pending clip is approved by policy and scheduled once on its clipper account', async () => {
  const w = world();
  const { report } = await w.run();
  assert.equal(report.counts.scheduled, 1, JSON.stringify(report));
  assert.equal(w.posts.length, 1);
  assert.deepEqual(w.posts[0].targets, [{ network: 'tiktok', accountId: 'open-1' }]);
  assert.match(w.posts[0].caption, /someone/);
  assert.equal(w.state().sourceAuthorizations['twitch-clip:a'].basis, 'owner_default_policy');
  await w.run();
  assert.equal(w.posts.length, 1);
  w.posts[0].status = 'published'; w.now = Date.parse(w.posts[0].publishAt) + 3 * 3600_000;
  await w.run();
  assert.deepEqual(w.cleaned, ['h1']);
});

test('prohibition, rejection, old sources, kill switch and the off switch stop publishing', async () => {
  for (const options of [{ policy: 'prohibited' }, { candidates: [clip('a', { approval: { status: 'rejected', pendingActionId: 'pa-a' } })] },
    { candidates: [clip('a', { publishedAt: new Date(NOW - 80 * 3600_000).toISOString() })] }]) {
    const w = world(options); await w.run(); assert.equal(w.posts.length, 0);
  }
  for (const env of [{ ...ENV, CLIPPERS_STREAMER_CLOUD_KILL_SWITCH: 'true' }, { ...ENV, CLIPPERS_STREAMER_HUB_PUBLISH_ENABLED: 'false' }, { ...ENV, CLIPPERS_STREAMERS_CLOUD_ENABLED: 'false' }]) {
    const w = world(); assert.equal((await w.run(env)).skipped, true); assert.equal(w.writes + w.posts.length, 0);
  }
});

test('at most three auto-approved clips per account and day', async () => {
  const w = world({ candidates: ['a', 'b', 'c', 'd', 'e', 'f'].map(x => clip(x)) });
  await w.run(); await w.run();
  const days = {}; for (const p of w.posts) { const d = new Date(Date.parse(p.publishAt) - 5 * 3600_000).toISOString().slice(0, 10); days[d] = (days[d] ?? 0) + 1; }
  assert.ok(w.posts.length > 0 && Object.values(days).every(n => n <= 3), JSON.stringify(days));
});

test('an unapproved hub brand leaves one waiting post, then blocks the lane', async () => {
  const w = world({ preapproved: false, candidates: ['a', 'b', 'c'].map(x => clip(x)) });
  await w.run();
  assert.equal(w.posts.length, 1);
  const again = await w.run();
  assert.ok(again.blockers.includes('hub_brand_not_preapproved'));
  assert.equal(again.report.status, 'hub_not_ready');
});

test('a lost response is reconciled from the hub and never resent', async () => {
  const w = world({ failPost: true });
  assert.equal((await w.run()).report.counts.verificationPending, 1);
  const { report } = await w.run();
  assert.equal(report.counts.reconciled, 1);
  assert.equal(w.posts.length, 1);
  assert.equal(w.state().cloudPublish.posts[0].status, 'scheduled');
});

test('a hub that is not publishing, or repeated failures, holds new clips', async () => {
  const old = new Date(NOW - 5 * 3600_000).toISOString(), row = (id, status) => ({ id, status, publishAt: old, caption: id, mediaUrls: [], targets: [{ network: 'tiktok', accountId: 'open-1' }] });
  assert.ok((await world({ posts: [row('1', 'scheduled')] }).run()).blockers.includes('hub_not_publishing'));
  assert.ok((await world({ posts: [row('1', 'failed'), row('2', 'failed')] }).run()).blockers.includes('recent_failures:6431685:tiktok:streamersus'));
});

test('the workflow publishes only on automatic runs, behind the switch, with no Metricool secret', async () => {
  const y = await readFile(new URL('../.github/workflows/clippers-streamers-publish.yml', import.meta.url), 'utf8');
  const step = y.slice(y.indexOf('- name: Publish through the Social Hub'), y.indexOf('- name: Download and render'));
  assert.match(step, /github\.event_name == 'workflow_run' && vars\.CLIPPERS_STREAMER_HUB_PUBLISH_ENABLED != 'false'/);
  assert.match(step, /CLIPPERS_TIKTOK_AUDIT_APPROVED \|\| 'false'/);
  assert.match(step, /CLIPPERS_STREAMER_CLOUD_KILL_SWITCH \|\| 'false'/);
  assert.doesNotMatch(step, /METRICOOL/);
});
