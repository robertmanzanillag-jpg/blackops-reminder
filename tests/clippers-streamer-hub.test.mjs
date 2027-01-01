import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fixtureGrants } from './helpers/clippers-source-authorization-fixture.mjs';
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

function world({ accounts = [MEMES, BLACKROOM], candidates = [clip('a')], posts = [], preapproved = true, policy = 'allowed_unless_prohibited', failPost = false, features = 'post-expiry' } = {}) {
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
    if (p === '/social-hub-agent/accounts') return { ...json(accounts), headers: new Headers({ 'x-social-hub-features': features }) };
    if (p === '/social-hub-agent/media' && w.failUploads) throw new Error('upload failed');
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
  w.failUploads = false;
  w.edit = f => { const s = w.state(); f(s); data.set(STREAMER_STATE_NAMESPACE('o'), JSON.stringify(s)); };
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

const nyDay = at => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(at));
const many = letters => [...letters].map(x => clip(x, { publishedAt: new Date(NOW - x.charCodeAt(0) * 120_000).toISOString() }));
async function wholeDay(w) { // one run per hour, 09:00 to 20:00 New York
  for (let h = 0; h < 12; h++) { w.now = Date.parse('2026-12-31T14:05:00Z') + h * 3600_000;
    for (const p of w.posts) if (p.status === 'scheduled' && Date.parse(p.publishAt) <= w.now) p.status = 'published';
    await w.run(); }
  const days = {}; for (const p of w.posts) days[nyDay(p.publishAt)] = (days[nyDay(p.publishAt)] ?? 0) + 1;
  return days;
}

test('three clips per account and New York day in total, across runs', async () => {
  assert.deepEqual(await wholeDay(world({ candidates: many('abcdefgh') })), { '2026-12-31': 3 });
});

test('the cap of three holds for retries after failed uploads and for owner-approved clips', async () => {
  const w = world({ candidates: many('abcdefgh') });
  w.now = Date.parse('2026-12-31T14:05:00Z'); w.failUploads = true; await w.run(); w.failUploads = false;
  assert.ok([...w.statuses.values()].includes('approved'));
  w.edit(s => { for (const c of s.candidates) if (w.statuses.get(c.approval.pendingActionId) === 'approved') c.approval.status = 'approved'; });
  assert.deepEqual(await wholeDay(w), { '2026-12-31': 3 });
  const owner = world({ candidates: many('abcdefgh').map(c => ({ ...c, approval: { ...c.approval, status: 'approved' } })) });
  const grants = fixtureGrants(owner.state().candidates, NOW);
  owner.edit(s => { s.sourceAuthorizations = grants; });
  assert.deepEqual(await wholeDay(owner), { '2026-12-31': 3 });
});

test('the cap of three holds when every response is lost', async () => {
  const w = world({ candidates: many('abcdefgh'), failPost: true });
  assert.deepEqual(await wholeDay(w), { '2026-12-31': 3 });
});

test('clips are scheduled at most four hours ahead and expire one hour after their slot', async () => {
  const w = world({ candidates: many('abcdefgh') });
  await w.run();
  assert.ok(w.posts.length > 0);
  for (const p of w.posts) {
    assert.ok(Date.parse(p.publishAt) - NOW <= 4 * 3600_000, p.publishAt);
    assert.equal(Date.parse(p.expiresAt) - Date.parse(p.publishAt), 3600_000);
  }
  assert.equal([...w.statuses.values()].filter(v => v !== 'pending').length, w.posts.length, 'no approval without a place');
});

test('a hub that does not enforce expiry receives nothing', async () => {
  const w = world({ features: '' }), out = await w.run();
  assert.ok(out.blockers.includes('hub_update_required'));
  assert.equal(w.writes + w.posts.length, 0);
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

test('a clip left unconfirmed counts as live: the same text or file is refused in any account and hour; a clear failure is not', async () => {
  const at = h => new Date(NOW + h * 3600_000).toISOString(), d = { brandId: '6431685', network: 'tiktok', account: 'streamersus' };
  const ask = async (results, item) => { const posts = [{ id: '1', status: 'failed', publishAt: at(-30), caption: 'same', mediaUrls: ['https://m/1'], targets: [{ network: 'tiktok', accountId: 'open-9' }], results }];
    const hub = createStreamerHub({ url: 'https://hub.example', token: 't'.repeat(40), fetch: world({ posts }).fetch, now: () => NOW }); assert.deepEqual(await hub.ready([d], { tiktokAudited: true }), []);
    return hub.preflight(d, { scheduledAt: at(1), caption: 'new', mediaUrl: 'https://m/2', ...item }); };
  const unsure = [{ status: 'failed', unconfirmed: true }], duplicate = e => e.detail === 'slot_duplicate_content';
  await assert.rejects(ask(unsure, { caption: 'same' }), duplicate); await assert.rejects(ask(unsure, { mediaUrl: 'https://m/1' }), duplicate);
  await ask(unsure, {}); await ask([{ status: 'failed' }], { caption: 'same' });
});

test('the workflow publishes only on automatic runs, behind the switch, with no Metricool secret', async () => {
  const y = await readFile(new URL('../.github/workflows/clippers-streamers-publish.yml', import.meta.url), 'utf8');
  const step = y.slice(y.indexOf('- name: Publish through the Social Hub'), y.indexOf('- name: Download and render'));
  assert.match(step, /github\.event_name == 'workflow_run' && vars\.CLIPPERS_STREAMER_HUB_PUBLISH_ENABLED != 'false'/);
  assert.match(step, /CLIPPERS_TIKTOK_AUDIT_APPROVED \|\| 'false'/);
  assert.match(step, /CLIPPERS_STREAMER_CLOUD_KILL_SWITCH \|\| 'false'/);
  assert.doesNotMatch(step, /METRICOOL/);
});

test('a failed publishing step stays visible and does not skip the render', async () => {
  const y = await readFile(new URL('../.github/workflows/clippers-streamers-publish.yml', import.meta.url), 'utf8');
  const at = name => y.indexOf(`- name: ${name}`);
  assert.match(y.slice(at('Publish through the Social Hub'), at('Download and render')), /id: hub_publish\s+continue-on-error: true/);
  assert.ok(at('Report a failed Social Hub publication') > at('Finalize render receipts'));
  assert.match(y.slice(at('Report a failed Social Hub publication')), /always\(\) && steps\.hub_publish\.outcome == 'failure'[\s\S]*exit 1/);
});
