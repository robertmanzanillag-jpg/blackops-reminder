// Adapter for Robert's in-house publishing hub ("blackops-hub", Metricool replacement).
// Registered in ./provider.mjs but NOT the default: only used with SOCIAL_PUBLISHING_PROVIDER=blackops-hub
// plus BLACKOPS_HUB_URL / SOCIAL_HUB_AGENT_TOKEN. Contract: docs/social-publishing-provider.md.
// Talks to the real agent API in server/social-hub/routes.ts (/social-hub-agent/posts...).
// It has no `legacy`/`createClient`, so the Metricool-only flows still fail closed until ported.
const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());
const AGENT = 'social-publishing';

async function hub(ctx, method, path, body) {
  const env = ctx.env || process.env;
  const base = clean(env.BLACKOPS_HUB_URL), token = clean(env.SOCIAL_HUB_AGENT_TOKEN);
  if (!/^https:\/\//.test(base) || token.length < 32) throw new Error('blackops_hub_not_configured');
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) };
  const response = await (ctx.fetcher || fetch)(new URL(path, base), { method, headers, redirect: 'error', body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
  const json = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`blackops_hub_http_${response.status}${json?.error ? `:${String(json.error).slice(0, 80)}` : ''}`);
  return json;
}

const MEDIA_KIND = (url) => (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(url) ? 'image' : 'video');
/** Hub post -> provider-neutral result. For one target, its receipt gives the public URL. */
function normal(post, network) {
  const r = (post?.results || []).find((x) => !network || x.network === network) || {};
  return {
    provider: 'blackops-hub',
    status: clean(post?.status) || 'unknown',
    providerPostId: post?.id ? String(post.id) : null,
    publicUrl: r.url || null,
    ...(r.status === 'published' && post?.publishAt ? { publishedAt: post.publishAt } : {}),
    ...(r.error ? { reason: String(r.error).slice(0, 200) } : {}),
    ...(post?.totals ? { metrics: post.totals } : {}),
  };
}

export const blackopsHubPublishingProvider = Object.freeze({
  name: 'blackops-hub',
  label: 'BlackOps Social Hub',
  async schedulePost(request, ctx = {}) {
    const { accountRef, mediaUrl, caption, hashtags = [], scheduledFor, idempotencyKey, brand } = request;
    const text = [clean(caption), ...hashtags.map(clean).filter(Boolean)].join(' ').trim();
    const post = await hub(ctx, 'POST', '/social-hub-agent/posts', {
      agent: AGENT,
      brand: clean(brand || ctx.brand) || 'blackroom',
      caption: text,
      mediaKind: MEDIA_KIND(mediaUrl),
      mediaUrls: [mediaUrl],
      targets: [{ network: accountRef.network, accountId: clean(accountRef.providerAccountId || accountRef.handle) }],
      publishAt: scheduledFor,
      idempotencyKey,
    });
    return normal(post, accountRef.network);
  },
  async getPublication(ref, ctx = {}) {
    return normal(await hub(ctx, 'GET', `/social-hub-agent/posts/${encodeURIComponent(ref.providerPostId)}?agent=${AGENT}`), ref.network);
  },
  async cancel(ref, ctx = {}) {
    return normal(await hub(ctx, 'POST', `/social-hub-agent/posts/${encodeURIComponent(ref.providerPostId)}/cancel`, { agent: AGENT }), ref.network);
  },
  async freeSlots({ accountRef }, ctx = {}) {
    const r = await hub(ctx, 'GET', `/social-hub-agent/best-time?networks=${encodeURIComponent(clean(accountRef?.network))}`);
    return { provider: 'blackops-hub', slots: r?.at ? [String(r.at)] : [], timezone: 'UTC' };
  },
  /** Metricool-style list of this agent's posts with metrics (from/to ISO). */
  async listPosts({ from, to } = {}, ctx = {}) {
    const q = new URLSearchParams({ agent: AGENT, ...(from ? { from } : {}), ...(to ? { to } : {}) });
    return hub(ctx, 'GET', `/social-hub-agent/posts/report?${q}`);
  },
});
