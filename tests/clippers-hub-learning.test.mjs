// The whole circle with the real hub code and an invented TikTok: publish -> read the results -> choose differently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

delete process.env.DATABASE_URL;
process.env.SOCIAL_HUB_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'hub-learning-'));
process.env.SOCIAL_HUB_AGENT_TOKEN = 't'.repeat(40);
process.env.SOCIAL_HUB_PUBLIC_URL = 'https://hub.example';
process.env.SOCIAL_HUB_SCHEDULER = 'on';
process.env.SOCIAL_HUB_PUBLISHING_ENABLED = 'true';
const { buildCreditCaption } = await import('../shared/clippers-streamer-policy.mjs');
const { STREAMER_STATE_NAMESPACE } = await import('../script/clippers-streamer-discovery.mjs');
const { runCloudPublisher, cloudPublishConfig, accountSchedule } = await import('../script/clippers-streamer-cloud-worker.mjs');
const { createStreamerHub, hubRowFor, hubReadings } = await import('../script/clippers-streamer-hub.mjs');
const { chooseHookVariant, computeGrowth, learnedHours, weeklySummary, killedHooks } = await import('../script/clippers-streamer-cloud-learning.mjs');
const { SocialHub, memorySocialHubStore, METRICS_EVERY_MS } = await import('../server/social-hub/scheduler.ts');
const { registerSocialHubRoutes } = await import('../server/social-hub/routes.ts');

const HOUR = 3600_000, DAY = 24 * HOUR, KEY = '6431685:tiktok:streamersus';
const START = Date.parse('2026-06-01T04:00:00Z'); // midnight in New York
const ENV = { CLIPPERS_STREAMER_HUB_PUBLISH_ENABLED: 'true', CLIPPERS_AUTO_APPROVE_ENABLED: 'true' };
const nyHour = at => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date(at)));
const nyDay = at => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(at));

/** `views(post, ageHours)` is what the invented TikTok answers for one of our posts. */
function world({ views = () => 1000, creators = ['100'], refuse = () => false, tap = () => null } = {}) {
  const w = { now: START, n: 0, tiktok: new Map(), network: [] };
  const ns = STREAMER_STATE_NAMESPACE('o');
  const data = new Map([[ns, JSON.stringify({ version: 1, updatedAt: null, lastRun: null, takedowns: [], signals: [], candidates: [], sourceAuthorizations: {},
    creators: Object.fromEntries(creators.map(id => [`twitch:${id}`, { key: `twitch:${id}`, platform: 'twitch', handle: `streamer${id}`, creatorGroupId: null, policy: { status: 'allowed_unless_prohibited', source: 'channel_description_checked' } }])) })]]);
  w.state = () => JSON.parse(data.get(ns));
  w.edit = f => { const s = w.state(); f(s); data.set(ns, JSON.stringify(s)); };
  w.ledger = () => w.state().cloudPublish;
  w.store = { read: async k => data.get(k) ?? null, transact: async (k, f) => { const v = await f(data.get(k) ?? null); data.set(k, v); return v; } };
  const statuses = new Map();
  const approvals = { statuses: async () => new Map(statuses), autoApprove: async (o, id) => { statuses.set(id, 'approved'); return true; }, markExecuted: async (o, id) => { statuses.set(id, 'executed'); } };
  const tiktok = async (url, init) => {
    const p = new URL(String(url)).pathname, body = JSON.parse(init.body); w.network.push(p);
    if (p.endsWith('/video/init/')) { w.inits = [...(w.inits ?? []), p]; // the answer is a job id, never the video's id
      const id = `v_pub_url~v2.${w.tiktok.size + 1}`, video = String(7400000000000000001n + BigInt(w.tiktok.size));
      w.tiktok.set(id, { video, at: w.now, sent: w.now, inbox: p.includes('/inbox/'), media: body.source_info.video_url }); return Response.json({ data: { publish_id: id } });
    }
    if (p.endsWith('/status/fetch/')) { const row = w.tiktok.get(body.publish_id);
      if (refuse(row)) return Response.json({ data: { status: 'FAILED', fail_reason: 'video_pull_failed' } });
      if (row.inbox) { const at = tap(row); // hours the owner takes to publish the draft; null: never
        if (at === null || w.now < row.sent + at * HOUR) return Response.json({ data: { status: 'SEND_TO_USER_INBOX' } }); row.at = row.sent + at * HOUR; }
      return new Response(`{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[${row.video}]}}`); }
    if (p.endsWith('/video/query/')) {
      const id = body.filters.video_ids[0], row = [...w.tiktok.values()].find(x => x.video === id);
      if (!row) return Response.json({ data: { videos: [] } });
      const post = w.ledger().posts.find(x => x.mediaUrl === row.media);
      return Response.json({ data: { videos: [{ id, create_time: Math.floor(row.at / 1000), view_count: views(post, (w.now - row.at) / HOUR), like_count: 5, comment_count: 1, share_count: 0 }] } });
    }
    throw new Error(`unexpected ${p}`);
  };
  w.social = new SocialHub({ store: memorySocialHubStore(), credentials: { get: async (network, accountId) => ({ network, accountId, accessToken: 'x' }) }, fetchImpl: tiktok, now: () => new Date(w.now), publishingEnabled: true, autoApproveBrands: ['clippers-streamers'] });
  const routes = new Map(), add = method => (p, ...h) => routes.set(`${method} ${p}`, h.at(-1)); let files = 0;
  registerSocialHubRoutes({ get: add('GET'), post: add('POST') }, { hub: () => w.social, isOwner: () => false, media: { put: async () => {}, get: async () => null, remove: async () => {} } });
  w.fetch = async (url, init = {}) => {
    const u = new URL(url), method = init.method ?? 'GET';
    if (u.pathname.startsWith('/social-hub-media/')) return { ok: true, status: 206 };
    if (u.pathname === '/social-hub-agent/media') return Response.json({ url: `https://hub.example/social-hub-media/m${++files}`, kind: 'video' });
    if (u.pathname === '/social-hub-agent/accounts') return Response.json([{ network: 'tiktok', accountId: 'open-1', label: '@streamersus' }], { headers: { 'x-social-hub-features': w.features ?? 'post-expiry,post-metrics' } });
    if (u.pathname === '/social-hub-agent/posts' && method === 'POST') { // the route queues on the process-wide hub: same input, this hub
      const { agent, ...input } = JSON.parse(init.body); return Response.json(w.social.create({ ...input, createdBy: `office:${agent}` })); }
    return new Promise((resolve, reject) => { let status = 200; const res = { status(c) { status = c; return res; }, set() { return res; }, json(b) { resolve(Response.json(b ?? null, { status })); return res; } };
      const h = routes.get(`${method} ${u.pathname}`); if (!h) return reject(new Error(`unexpected ${method} ${u.pathname}`));
      Promise.resolve(h({ headers: init.headers ?? {}, query: Object.fromEntries(u.searchParams), body: init.body ? JSON.parse(init.body) : {}, params: {} }, res)).catch(reject); });
  };
  w.supply = () => w.edit(s => { // fresh clips from every creator, scores mixed between them
    s.candidates = creators.flatMap((id, k) => Array.from({ length: 4 }, () => { const n = ++w.n, base = { handle: `streamer${id}`, platform: 'twitch', sourceUrl: `https://clips.twitch.tv/c${n}`, title: `Moment number ${n}` };
      return { ...base, id: `twitch-clip:c${n}`, kind: 'clip', creatorKey: `twitch:${id}`, language: 'en', durationSec: 30, views: 9000, score: 3 + (n * 7 + k) % 10 / 10, publishedAt: new Date(w.now - 2 * HOUR - n * 90_000 % DAY).toISOString(),
        observedAt: new Date(w.now).toISOString(), clipPolicy: { status: 'allowed_unless_prohibited' }, download: { mode: 'needs_local_download' }, approval: { status: 'pending', pendingActionId: `pa-${n}` }, caption: buildCreditCaption(base) }; }));
    for (const c of s.candidates) statuses.set(c.approval.pendingActionId, 'pending'); });
  w.audited = true;
  w.run = async (env = ENV) => {
    const hub = createStreamerHub({ url: 'https://hub.example', token: 't'.repeat(40), fetch: w.fetch, now: () => w.now });
    const blockers = await hub.ready(cloudPublishConfig(env).destinations, { tiktokAudited: w.audited });
    return { blockers, ...await runCloudPublisher({ env, now: w.now, clock: () => w.now, owner: 'o', store: w.store, approvals, hub, fetch: w.fetch, makeDir: () => mkdtemp(path.join(tmpdir(), 'hub-l-')),
      download: async ({ candidate, workDir }) => { w.last = candidate.id; return { file: path.join(workDir, 's.mp4'), cut: { start: 0, duration: 30 } }; },
      render: async ({ workDir }) => { const file = path.join(workDir, 'r.mp4'); await writeFile(file, w.last); return { file, sha256: Buffer.from(w.last).toString('hex').padEnd(64, '0').slice(0, 64), durationSec: 30, sizeBytes: 1 }; } }) };
  };
  w.wake = () => w.fetch('https://hub.example/social-hub-agent/tick', { method: 'POST', headers: { authorization: `Bearer ${'t'.repeat(40)}` }, body: '{}' });
  /** Whole days: the worker at 9, 12, 15 and 18, and something that wakes the hub every hour (`awake`). */
  w.days = async (days, { awake = true, worker = true, env } = {}) => { const reports = [];
    for (let d = 0; d < days; d++) { const day = w.now; w.supply();
      for (let h = 0; h < 24; h++) { w.now = day + h * HOUR + 60_000; if (awake) await w.wake();
        if (worker && [9, 12, 15, 18].includes(h)) { w.now = day + h * HOUR + 5 * 60_000; if (h === 9) w.supply(); reports.push((await w.run(env)).report); } }
      w.now = day + DAY; }
    return reports; };
  return w;
}
const since = (w, at) => w.ledger().posts.filter(p => p.attemptedAt && Date.parse(p.attemptedAt) >= at);

test('from publishing to a different next choice: hook, hour and creator, with nobody approving', async () => {
  const w = world({ creators: ['100', '200'], views: (p, age) => Math.round(Math.min(age, 40) * 50 * (p.hookVariant === 'teaser' ? 3 : 1) * (nyHour(p.scheduledAt) === 20 ? 2 : 1) * (p.creatorKey === 'twitch:200' ? 1.6 : 1)) });
  await w.days(20);
  const c = w.ledger(), measured = c.posts.filter(p => p.observation);
  assert.ok(measured.length >= 40, `${measured.length} measured`);
  for (const p of measured) {
    assert.ok(p.observation.ageHours >= 24 && p.observation.ageHours < 48, `${p.observation.ageHours}`);
    assert.equal(p.observation.source, 'social_hub'); assert.equal(p.observation.completionRate, null); assert.equal(p.observation.saves, null);
    const real = [...w.tiktok.values()].find(x => x.media === p.mediaUrl);
    assert.equal(p.observation.platformPostId, real.video, 'the exact id, digit by digit');
    assert.equal(p.observation.ageHours, Math.round((Date.parse(p.observation.observedAt) - Math.floor(real.at / 1000) * 1000) / HOUR * 100) / 100);
  }
  assert.equal(c.learning.hookPreference[KEY], 'teaser', JSON.stringify(c.learning.experiments));
  const from = w.now; await w.days(10);
  const next = since(w, from), share = f => next.filter(f).length / next.length;
  assert.equal(next.length, 30, 'three a day, every day');
  assert.ok(share(p => p.hookVariant === 'teaser') >= 0.65, `teaser ${share(p => p.hookVariant === 'teaser')}`);
  assert.ok(share(p => nyHour(p.scheduledAt) === 20) >= 0.3, 'the best hour goes out every day');
  assert.ok(share(p => p.creatorKey === 'twitch:200') >= 0.65, 'the creator that works goes first');
  const early = c.posts.filter(p => Date.parse(p.scheduledAt) < START + 3 * DAY);
  assert.ok(early.some(p => p.creatorKey === 'twitch:100') && early.some(p => nyHour(p.scheduledAt) !== 20), 'before measuring it had no favourite');
  assert.equal(w.ledger().posts.every(p => p.status === 'scheduled'), true);
});

test('the hub asleep all day: the worker visits alone still leave a reading inside 24-48 h', async () => {
  const w = world(); await w.days(5, { awake: false });
  // Only what was due when the worker came could go out: the rest expired. Those that did are all measured.
  const out = w.social.list({ status: 'published' }), old = out.filter(p => w.now - Date.parse(p.publishAt) > 48 * HOUR);
  for (const p of old) assert.ok(w.ledger().posts.find(x => x.metricoolId === p.id).observation, p.publishAt);
  assert.ok(w.social.list({ status: 'cancelled' }).length > 0, 'without something waking the hub, clips expire unpublished');
});

test('the worker stopped for four days: each clip still keeps the reading of its own window', async () => {
  const w = world({ views: (p, age) => Math.round(age * 100) });
  await w.days(1); await w.days(4, { worker: false }); await w.days(1);
  const first = w.ledger().posts.filter(p => Date.parse(p.scheduledAt) < START + DAY);
  assert.equal(first.length, 3);
  for (const p of first) assert.ok(p.observation.ageHours >= 24 && p.observation.ageHours < 31 && p.observation.views < 3100, JSON.stringify(p.observation));
});

test('what does badly is paused, judged only on clips of 24-48 h', () => {
  const now = START + 10 * DAY, post = (i, extra = {}) => ({ id: `p${i}`, destinationKey: KEY, status: 'scheduled', creatorKey: 'twitch:1', hookVariant: 'title', platformPostId: `v${i}`, scheduledAt: new Date(now - (3 + i * 0.1) * DAY).toISOString(), ...extra });
  const row = (i, views, age, early = null) => ({ id: `v${i}`, views, publishedAt: new Date(now - age * HOUR).toISOString(), observedAt: new Date(now).toISOString(), actualAgeHours: age, early });
  const seen = i => ({ observation: { views: 100, ageHours: 25, platformPostId: `v${i}`, observedAt: new Date(now).toISOString(), publishedAt: new Date(now - 72 * HOUR).toISOString() } });
  const six = [0, 1, 2, 3, 4, 5];
  const young = computeGrowth({ posts: six.map(i => post(i)), accountPosts: { [KEY]: six.map(i => row(i, 10, 2)) }, now, exact: true });
  assert.deepEqual(young.kills, [], 'two-hour-old clips decide nothing');
  assert.equal(young.accounts[KEY].source, 'social_hub'); assert.equal(young.accounts[KEY].scaled, false);
  const old = computeGrowth({ posts: six.map(i => post(i, seen(i))), accountPosts: { [KEY]: six.map(i => row(i, 100, 72)) }, now, exact: true });
  assert.deepEqual(killedHooks(old, KEY, now), ['title']);
  // A nearby clip with another id is never used.
  const other = computeGrowth({ posts: [post(0)], accountPosts: { [KEY]: [{ ...row(9, 50_000, 72), publishedAt: post(0).scheduledAt }] }, now, exact: true });
  assert.deepEqual([other.breakouts, other.kills], [[], []]);
  // A clip that passed 10k in its first day keeps its follow-ups after it is a day old.
  const hot = computeGrowth({ posts: [post(0)], accountPosts: { [KEY]: [row(0, 30_000, 30, { views: 12_000, ageHours: 23 })] }, now, exact: true });
  assert.equal(hot.breakouts.length, 1);
});

test('the reading of the window is kept, never the newest, and identity is exact', () => {
  const at = h => new Date(START + h * HOUR).toISOString(), snap = (h, views) => ({ capturedAt: at(h), views });
  const row = { hubPostId: 'h1', network: 'tiktok', accountId: 'a', externalId: 'v1', publishedAt: at(0), snapshots: [snap(60, 900), snap(30, 500), snap(12, 100), { capturedAt: at(26) }] };
  assert.deepEqual(hubReadings(row).map(s => [s.ageHours, s.views]), [[12, 100], [30, 500], [60, 900]], 'a reading without views is not a zero');
  const dest = { network: 'tiktok' }, post = { metricoolId: 'h1' }, account = { accountId: 'a' };
  assert.equal(hubRowFor(post, dest, account, [row]), row);
  for (const rows of [[{ ...row, hubPostId: 'h2' }], [{ ...row, accountId: 'b' }], [{ ...row, network: 'facebook' }], [row, { ...row }], [{ ...row, externalId: '' }], [{ ...row, publishedAt: null }]]) assert.equal(hubRowFor(post, dest, account, rows), null);
  assert.equal(hubRowFor(post, dest, null, [row]), null);
});

test('prohibitions, takedowns, the kill switch and the cap of three win over what was learned', async () => {
  const w = world({ creators: ['100', '200'], views: p => p.creatorKey === 'twitch:200' ? 9000 : 400 });
  await w.days(8);
  const boost = w.ledger().learning.creatorBoost; assert.ok(boost['twitch:200'] > boost['twitch:100'], JSON.stringify(boost));
  const before = w.state(); let from = w.now;
  for (const [what, change] of [['prohibited', s => { s.creators['twitch:200'].policy = { status: 'prohibited', source: 'owner' }; }],
    ['takedown', s => { s.takedowns.push({ id: 't1', creatorKey: 'twitch:200', reason: 'DMCA', receivedAt: new Date(w.now).toISOString(), removeBy: new Date(w.now + DAY).toISOString() }); }]]) {
    w.edit(s => { s.creators = structuredClone(before.creators); change(s); });
    from = w.now; await w.days(1);
    assert.ok(since(w, from).length > 0 && since(w, from).every(p => p.creatorKey === 'twitch:100'), `${what}: the favourite does not go out once more`);
  }
  const perDay = {}; for (const p of w.social.list()) perDay[nyDay(p.publishAt)] = (perDay[nyDay(p.publishAt)] ?? 0) + 1;
  assert.ok(Math.max(...Object.values(perDay)) <= 3, JSON.stringify(perDay));
  from = w.now; await w.days(1, { env: { ...ENV, CLIPPERS_STREAMER_CLOUD_KILL_SWITCH: 'true' } });
  assert.equal(since(w, from).length, 0);
});

test('hours: all get measured, then the best lead, paused ones stay out and a missed one is replaced', () => {
  const posts = [], hours = [10, 12, 16, 18, 20], obs = views => ({ views, ageHours: 25 }), day = i => `2026-06-${String(i + 1).padStart(2, '0')}`;
  const at = (i, h) => new Date(Date.parse(`${day(i)}T04:00:00Z`) + h * HOUR).toISOString();
  const used = new Set(); for (let i = 0; i < 15; i++) for (const h of learnedHours({ posts, destinationKey: KEY, day: day(i), hours, cap: 3 }).slots) used.add(h);
  assert.deepEqual([...used].sort((a, b) => a - b), hours);
  for (const h of hours) for (let i = 0; i < 5; i++) posts.push({ destinationKey: KEY, hookVariant: 'title', scheduledAt: at(i, h), observation: obs(h === 18 ? 900 : h === 10 ? 800 : 100) });
  for (let i = 0; i < 20; i++) { const { slots, source } = learnedHours({ posts, destinationKey: KEY, day: day(i), hours, cap: 3 }); assert.equal(source, 'own_results'); assert.ok(slots.includes(18) && slots.includes(10) && slots.length === 3); }
  assert.ok(!learnedHours({ posts, destinationKey: KEY, day: day(1), hours: hours.filter(h => h !== 18), cap: 3 }).slots.includes(18));
  assert.deepEqual(learnedHours({ posts, destinationKey: KEY, day: day(1), hours, cap: 3, notBefore: 17, taken: [12] }).slots, [18, 20]);
  const plan = accountSchedule({ posts, growth: { kills: [{ destinationKey: KEY, arm: 'slot', value: 18 }] } }, { brandId: '6431685', network: 'tiktok', account: 'streamersus' }, START + 20 * DAY + 9 * HOUR, { directPublish: true, dailyCap: 3, leadMinutes: 30 });
  assert.ok(plan.slots.length === 3 && !plan.slots.includes('18:00'), plan.slots.join());
  const own = { hookPreference: { [KEY]: 'teaser', other: 'title' } };
  assert.equal(Array.from({ length: 100 }, (_, i) => chooseHookVariant(own, `c${i}`, undefined, KEY).variant).filter(v => v === 'teaser').length > 65, true);
});

test('a hub without results, an old hub and a TikTok refusal are said, never filled in', async () => {
  const old = world(); old.features = 'post-expiry'; const reports = await old.days(3);
  assert.ok(reports.some(r => r.heldReasons.includes('hub_metrics_update_required')));
  assert.equal(old.ledger().posts.some(p => p.observation), false);
  const no = world({ refuse: () => true }); await no.days(3);
  assert.ok(no.social.list().some(p => p.status === 'failed' && p.results[0].error === 'tiktok: video_pull_failed'), 'accepted by TikTok and later refused is not published');
  assert.equal(no.ledger().posts.some(p => p.observation), false);
});

test('metrics are collected by the clock, so a restart does not lose the count', async () => {
  const w = world(); w.supply(); w.now = START + 9 * HOUR; await w.run();
  const store = memorySocialHubStore({ posts: w.social.list().map(p => ({ ...p, publishAt: new Date(w.now).toISOString() })), metrics: [] }); let now = w.now, calls = 0;
  const boot = () => new SocialHub({ store, credentials: { get: async () => { calls++; return null; } }, now: () => new Date(now) });
  assert.equal(await boot().collectMetricsIfDue(), true); now += HOUR;
  assert.equal(await boot().collectMetricsIfDue(), false); now += METRICS_EVERY_MS;
  assert.equal(await boot().collectMetricsIfDue(), true);
});

test('the weekly summary is short, plain and written once a week', async () => {
  const w = world({ creators: ['100', '200'], views: p => p.hookVariant === 'teaser' ? 2000 : 200 }); await w.days(16);
  const s = w.ledger().weeklySummary; assert.equal(s.lines.length, 4); assert.ok(s.lines.every(l => l.length <= 160), JSON.stringify(s.lines));
  assert.match(s.lines[0], /publicados, \d+ medidos.*no se mide cuánto del video ven/); assert.match(s.lines[1], /con intriga en @streamersus/); assert.match(s.lines[2], /gancho con el título/); assert.match(s.lines[3], /8 de cada 10/);
  const { streamerStatusView } = await import('../server/clippers-streamers-status.ts');
  assert.deepEqual(streamerStatusView(JSON.stringify(w.state()), w.now).cloudPublish.weekly.length, 4);
  const empty = weeklySummary({ posts: [], now: START }).lines; assert.match(empty[1], /todavía no hay clips medidos suficientes/); assert.match(empty[2], /nada/);
});

const drafts = async work => { process.env.SOCIAL_HUB_TIKTOK_INBOX_ENABLED = 'true'; try { await work(); } finally { delete process.env.SOCIAL_HUB_TIKTOK_INBOX_ENABLED; } };
test('without the audit clips go as drafts, and only with the switch; nothing is learned until the owner publishes them', () => drafts(async () => {
  const off = world(); off.audited = false; await off.days(1); assert.equal(off.social.list().length, 0, 'the hub does not offer drafts: held');
  const w = world({ tap: () => null }); w.audited = false; w.features = 'post-expiry,post-metrics,tiktok-inbox'; await w.days(4);
  assert.ok(w.inits.length > 0 && w.inits.every(p => p.includes('/inbox/')), 'never the public route');
  assert.ok(w.social.list().every(p => ['draft_sent', 'scheduled', 'cancelled', 'failed'].includes(p.status))); assert.equal(w.ledger().posts.some(p => p.observation), false);
  assert.ok(w.social.pendingDrafts('open-1') <= 5); const perDay = {}; for (const p of w.social.list({ status: 'draft_sent' })) perDay[nyDay(p.publishAt)] = (perDay[nyDay(p.publishAt)] ?? 0) + 1; assert.ok(Math.max(...Object.values(perDay)) <= 3);
}));

test('a draft published 30 hours later is measured from that moment, and its hour is the real one', () => drafts(async () => {
  const w = world({ tap: () => 30, views: (p, age) => Math.round(age * 100) }); w.audited = false; w.features = 'post-expiry,post-metrics,tiktok-inbox'; await w.days(6);
  const seen = w.ledger().posts.filter(p => p.observation); assert.ok(seen.length >= 3);
  for (const p of seen) { const row = [...w.tiktok.values()].find(x => x.media === p.mediaUrl); assert.equal(Date.parse(p.observation.publishedAt), Math.floor(row.at / 1000) * 1000); assert.ok(p.observation.ageHours >= 24 && p.observation.ageHours < 48 && p.observation.views < 4800); }
}));

test('an old Facebook hold ends when the owner connects the page after it, not before', async () => {
  const FB = '6591612:facebook:1193011863901514', env = { ...ENV, CLIPPERS_STREAMER_CLOUD_DESTINATIONS: `${KEY},${FB}` };
  for (const [days, status] of [[-1, 'held_owner_action'], [1, 'active']]) { const w = world(); w.supply(); w.now = START + 9 * HOUR;
    w.edit(s => { s.cloudPublish = { version: 1, clips: {}, posts: [], holds: { [FB]: { status: 'held_owner_action', reason: 'x', since: new Date(START - 5 * DAY).toISOString() } }, heldQueue: [] }; });
    const inner = w.fetch; w.fetch = async (u, i) => new URL(u).pathname === '/social-hub-agent/accounts' ? Response.json([{ network: 'facebook', accountId: '1193011863901514', label: 'Page', connectedAt: new Date(START - (5 - days) * DAY).toISOString() }], { headers: { 'x-social-hub-features': 'post-expiry,post-metrics' } }) : inner(u, i);
    await w.run(env); assert.equal(w.ledger().holds[FB].status, status); }
});
