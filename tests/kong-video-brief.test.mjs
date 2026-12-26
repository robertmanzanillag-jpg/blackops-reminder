import test from 'node:test';
import assert from 'node:assert/strict';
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

test('local observations produce a dated, deduplicated brief even with legacy flags',async t=>{
  const deny=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected transport')});
  const files=new Map();
  for(const dryRun of [true,false]){
    const report=await runKongVideoBrief({now:NOW,env:{KONG_CLIPS_PUBLISH:'true'},dryRun,
      snapshot:{account:'tiktok:@kongnightlife',generatedAt:day(0),rows},ops:{observe:deny},
      write:async(k,v)=>files.set(k,v),registry:{metricool:{getPostAnalytics:deny}}});
    assert.equal(report.counts.posts,3);
    assert.equal(report.office,'skipped');
    assert.equal(report.publish.publish,false);
  }
  assert.equal(files.size,1);
  assert.ok([...files.values()][0].includes('Observaciones locales del '+day(0)));
  assert.equal(deny.mock.callCount(),0);
});
test('absent, stale, invalid or future data only create a separate editorial artifact',async()=>{
  const valid={account:'tiktok:@kongnightlife',generatedAt:day(0),rows};
  for(const snapshot of [null,{}, {...valid,account:'other'}, {...valid,generatedAt:day(15)}, {...valid,generatedAt:day(-1)}, {...valid,rows:[]},
    {...valid,rows:rows.map(r=>({...r,network:'youtube'}))}, {...valid,rows:rows.map(r=>({...r,account:'other'}))}]) {
    const report=await runKongVideoBrief({now:NOW,snapshot,write:async(k,v)=>{
      assert.ok(k.endsWith('.editorial.md')); assert.match(v,/Propuesta sin medir/);
    }});
    assert.equal(report.status,'no_measured_posts');assert.equal(report.counts.posts,0);
  }
});
