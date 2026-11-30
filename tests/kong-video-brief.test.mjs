import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { measuredPosts, buildKongVideoBrief, renderKongVideoBriefMarkdown, hookOf, languageOf, formatOf, lengthBucket, safeText, KONG_ANALYTICS_BRANDS } from '../shared/kong-video-brief.mjs';
import { runKongVideoBrief, publishDecision } from '../script/kong-video-brief.mjs';

const NOW = Date.parse('2026-11-30T15:00:00Z');
const day = n => new Date(NOW - n * 86_400_000).toISOString();
const rows = [
  { videoId: '111', views: 900, likes: 40, comments: 3, shares: 5, publishedAt: day(1), durationSec: 12, text: 'We said one more song. The beach is open. #KONG\nFootage: X / Pexels.' },
  { videoId: '111', views: 950, likes: 41, publishedAt: day(1), durationSec: 12, text: 'We said one more song. The beach is open.' }, // same video via the sibling brand
  { videoId: '222', views: 300, likes: 10, publishedAt: day(2), durationSec: 25, text: 'La noche en el club empieza con KONG' },
  { videoId: '333', views: 120, publishedAt: day(3), durationSec: 40, text: 'Descarga la app KONG y reserva tu mesa' },
  { videoId: '444', views: 80, publishedAt: day(20), text: 'too old' },
  { videoId: '555', publishedAt: day(1), text: 'no views: not measured' },
];

test('measuredPosts dedupes the shared TikTok account, drops unmeasured and old rows', () => {
  const posts = measuredPosts(rows, { now: NOW });
  assert.deepEqual(posts.map(p => [p.postId, p.views]), [['111', 950], ['222', 300], ['333', 120]]);
  assert.deepEqual(KONG_ANALYTICS_BRANDS, [6475033, 6431692]);
});

test('features: hook, language, format, length, privacy', () => {
  assert.equal(hookOf('We said one more song #KONG\nmore'), 'We said one more song');
  assert.equal(languageOf('La noche en el club'), 'es');
  assert.equal(languageOf('We said one more song'), 'en');
  assert.equal(formatOf('Footage: someone / Pexels'), 'stock_broll');
  assert.equal(formatOf('Descarga la app'), 'app_promo');
  assert.equal(lengthBucket(12), '<15s');
  assert.equal(lengthBucket(undefined), 'unknown');
  assert.equal(safeText('call +58 412 555 1234 or a@b.com https://x.y/z ok'), 'call or ok');
});

test('brief reports only measured numbers and 3-5 ideas', () => {
  const brief = buildKongVideoBrief({ posts: measuredPosts(rows, { now: NOW }), now: NOW });
  assert.equal(brief.totals.posts, 3);
  assert.equal(brief.totals.views, 1370);
  assert.equal(brief.top[0].views, 950);
  assert.ok(brief.ideas.length >= 3 && brief.ideas.length <= 5);
  assert.ok(brief.heldReasons.includes('SMALL_SAMPLE'));
  assert.equal(brief.publisher, 'externo:codex');
  const md = renderKongVideoBriefMarkdown(brief);
  assert.match(md, /Codex es el unico publicador/);
  assert.match(md, /\| 1 \| 950 \|/);
});

test('no measured posts: no invented ideas, explicit held reason', () => {
  const brief = buildKongVideoBrief({ posts: [], now: NOW });
  assert.deepEqual(brief.ideas, []);
  assert.deepEqual(brief.heldReasons, ['NO_MEASURED_POSTS']);
  assert.match(renderKongVideoBriefMarkdown(brief), /Sin publicaciones medidas/);
});

test('publishing is never enabled from this job', () => {
  assert.deepEqual(publishDecision({}), { publish: false, reason: 'kong_publish_off' });
  assert.equal(publishDecision({ KONG_CLIPS_PUBLISH: 'true' }).publish, false);
});

test('run: reads both KONG brands via the seam, writes the brief, stores office state only when not dry-run', async () => {
  const seen = [];
  const registry = { metricool: { getPostAnalytics: async ({ blogId }) => { seen.push(blogId); return blogId === 6475033 ? rows : rows.slice(0, 1); } } };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kong-brief-'));
  const observed = [];
  const ops = { observe: async input => observed.push(input) };
  const dry = await runKongVideoBrief({ env: {}, now: NOW, registry, dryRun: true, out: path.join(dir, 'a.md'), ops });
  assert.deepEqual(seen, [6475033, 6431692]);
  assert.equal(dry.office, 'skipped');
  assert.equal(observed.length, 0);
  assert.equal(dry.counts.posts, 3);
  const live = await runKongVideoBrief({ env: {}, now: NOW, registry, out: path.join(dir, 'b.md'), ops });
  assert.equal(live.office, 'stored');
  assert.equal(observed[0].posts.length, 3);
  assert.match(await readFile(path.join(dir, 'b.md'), 'utf8'), /# KONG video brief/);
});

test('run: unknown analytics provider fails closed', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kong-brief-'));
  const r = await runKongVideoBrief({ env: { SOCIAL_ANALYTICS_PROVIDER: 'nope' }, now: NOW, dryRun: true, out: path.join(dir, 'c.md') });
  assert.equal(r.status, 'no_measured_posts');
  assert.ok(r.heldReasons.some(h => h.startsWith('unknown_social_analytics_provider')));
});
