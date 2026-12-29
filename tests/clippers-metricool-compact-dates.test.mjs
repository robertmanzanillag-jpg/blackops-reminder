import test from 'node:test';
import assert from 'node:assert/strict';
import { measuredPosts } from '../shared/kong-video-brief.mjs';
import { parseMetricoolPostAnalytics } from '../script/social-analytics/metricool.mjs';
import { analyticsTimestamp, createPortfolioMetricool } from '../script/clippers-portfolio-metricool.mjs';

test('analyticsTimestamp parses compact, ISO, epoch and object forms', () => {
  assert.equal(analyticsTimestamp('20261126000206'), '2026-11-26T00:02:06.000Z');
  assert.equal(analyticsTimestamp(20261126000206), '2026-11-26T00:02:06.000Z');
  assert.equal(analyticsTimestamp('202611260002'), '2026-11-26T00:02:00.000Z');
  assert.equal(analyticsTimestamp('2026-11-26T00:02:06Z'), '2026-11-26T00:02:06.000Z');
  assert.equal(analyticsTimestamp('2026-11-26T00:02:06'), '2026-11-26T00:02:06.000Z');
  assert.equal(analyticsTimestamp(1795651326), new Date(1795651326000).toISOString());
  assert.equal(analyticsTimestamp('1795651326000'), new Date(1795651326000).toISOString());
  assert.equal(analyticsTimestamp({ dateTime: '2026-11-26T00:02:06', timezone: 'UTC' }), '2026-11-26T00:02:06.000Z');
  assert.equal(analyticsTimestamp('20261332000000'), null);
  assert.equal(analyticsTimestamp('garbage'), null);
});

test('offline parser keeps @news305miami TikTok rows with compact dates', async () => {
  const rows = [
    { videoId: '7711769662740122911', publicUrl: 'https://www.tiktok.com/@news305miami/video/7711769662740122911', created: '20261126000206', createTime: '20261126000206', updatedAt: '20261126120000', views: 812, likes: 40, text: 'Clip uno' },
    { videoId: '7712635025379970335', createTime: 20261124183011, views: 95, text: 'Clip dos' },
  ];
  let calls = 0;
  assert.throws(() => createPortfolioMetricool({ token:'fixture-token', userId:'1', env:{},
    fetcher:async () => { calls++; throw Error('unexpected transport'); } }), /METRICOOL_DISABLED/);
  assert.equal(calls,0);
  const posts = parseMetricoolPostAnalytics({ data: rows });
  assert.equal(posts.length, 2);
  assert.deepEqual(posts.map(p => p.videoId), ['7711769662740122911', '7712635025379970335']);
  assert.equal(analyticsTimestamp(posts[0].publishedAt), '2026-11-26T00:02:06.000Z');
  assert.equal(analyticsTimestamp(rows[0].updatedAt), '2026-11-26T12:00:00.000Z');
});

test('offline parser accepts live-shaped rows: shareurl with query + string counts', async () => {
  const rows = [
    { created: '20261124160512', shareurl: 'https://www.tiktok.com/@news305miami/video/7711769662740122911?utm_campaign=tt4d_open_api&utm_source=x', views: '87', likes: '3', description: 'Clip tres' },
    { created: '20261124160000', shareurl: 'https://www.tiktok.com/@news305miami/video/7711769662740122000', views: '8.5', description: 'bad views' },
  ];
  let calls = 0;
  assert.throws(() => createPortfolioMetricool({ token:'fixture-token', userId:'1', env:{},
    fetcher:async () => { calls++; throw Error('unexpected transport'); } }), /METRICOOL_DISABLED/);
  assert.equal(calls,0);
  const posts = parseMetricoolPostAnalytics({ data: rows });
  assert.equal(posts.length,2);
  const measured = measuredPosts(posts.map(p => ({ ...p, publishedAt: analyticsTimestamp(p.publishedAt) })),
    { now: Date.parse('2026-11-26T15:00:00Z') });
  assert.deepEqual(measured.map(p => p.postId),['7711769662740122911']);
  assert.equal(Number.isSafeInteger(posts[1].views),false);
  assert.equal(Number.isSafeInteger(posts[0].views),true);
  assert.equal(posts[0].videoId, '7711769662740122911');
  assert.equal(posts[0].views, 87);
  assert.equal(posts[0].likes, 3);
  assert.equal(posts[0].text, 'Clip tres');
});

test('analyticsTimestamp handles string createTime variants', () => {
  for (const v of ['1795651326', '2026-11-26T00:02:06+0000', '2026-11-26 00:02:06', '2026-11-26T00:02:06.000+00:00', 'Thu, 26 Nov 2026 00:02:06 GMT'])
    assert.equal(analyticsTimestamp(v)?.slice(0, 10), v === '1795651326' ? new Date(1795651326000).toISOString().slice(0, 10) : '2026-11-26', v);
});
