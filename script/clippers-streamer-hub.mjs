// Direct publishing for the streamer clips through the in-house Social Hub (network APIs, no Metricool).
// Readiness is checked before anything is approved, downloaded or written, so a missing connection never
// consumes an approval or leaves a clip waiting. Only the allowlisted clipper accounts can be targeted.
import { destinationKey, localDay, localHour } from './clippers-portfolio-metricool.mjs';

const HOUR = 3_600_000;
export const HUB_AGENT = 'clippers-streamers';
export const HUB_BRAND = 'clippers-streamers'; // value to list in SOCIAL_HUB_AUTO_APPROVE_BRANDS on the hub
export const HUB_DAILY_CAP = 3; // owner policy: per account and New York day, whatever approved the clip
// The agent API cannot cancel a scheduled post, so a later prohibition, takedown or kill switch cannot recall it.
// Clips are therefore scheduled at most this far ahead (one publishing window plus the minimum lead).
export const HUB_HORIZON_MS = 4 * HOUR;
export const HUB_MAX_DELAY_MS = HOUR; // after this the hub expires the post instead of publishing it late
const LIVE = new Set(['scheduled', 'publishing', 'published', 'partially_published']);
const VIA = 'social_hub';

/** Exact match only: TikTok by @username, Facebook by page id. A display name never matches. */
export function hubAccountFor(destination, accounts) {
  const wanted = String(destination.account).toLowerCase();
  return (Array.isArray(accounts) ? accounts : []).find(a => a?.network === destination.network && a.accountId &&
    (destination.network === 'tiktok' ? String(a.label ?? '').toLowerCase() === `@${wanted}` : String(a.accountId) === wanted)) ?? null;
}

export function createStreamerHub({ url, token, fetch: fetchImpl = globalThis.fetch, now = Date.now }) {
  const base = String(url ?? '').trim().replace(/\/$/, '');
  if (!/^https:\/\//.test(base) || String(token ?? '').trim().length < 32) throw new Error('hub_credentials_unavailable');
  const call = async (path, init = {}) => {
    const r = await fetchImpl(base + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(120_000),
      headers: { ...(init.headers ?? {}), authorization: `Bearer ${String(token).trim()}` } });
    if (!r.ok) throw new Error(`hub_http_${r.status}`);
    if (init.features) init.features.value = r.headers?.get('x-social-hub-features') ?? '';
    return r.json();
  };
  const post = (path, body) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const accounts = new Map();
  const own = async () => {
    const rows = await call(`/social-hub-agent/posts?agent=${HUB_AGENT}`);
    if (!Array.isArray(rows)) throw new Error('hub_posts_unverified');
    return rows;
  };
  const accountOf = d => {
    const a = accounts.get(destinationKey(d));
    if (!a) throw new Error('destination_not_allowlisted');
    return a;
  };
  const hub = {
    destinations: [], stopped: null,
    /** Read-only. Returns the reasons that keep each destination (or the whole lane) from publishing. */
    async ready(destinations, { tiktokAudited = false } = {}) {
      const features = { value: '' };
      const connected = await call('/social-hub-agent/accounts', { features });
      const rows = await own();
      const blockers = [];
      hub.destinations = [];
      accounts.clear();
      if (rows.some(p => p.status === 'pending_approval')) blockers.push('hub_brand_not_preapproved');
      if (rows.some(p => p.status === 'scheduled' && now() - Date.parse(p.publishAt) > 2 * HOUR)) blockers.push('hub_not_publishing');
      // An older hub would accept the expiry field and ignore it.
      if (!features.value.split(',').map(f => f.trim()).includes('post-expiry')) blockers.push('hub_update_required');
      const laneBlocked = blockers.length > 0;
      for (const d of destinations) {
        const key = destinationKey(d), account = hubAccountFor(d, connected);
        if (!account) { blockers.push(`account_not_connected:${key}`); continue; }
        // An unaudited TikTok app can only post privately. That is never treated as publishing.
        if (d.network === 'tiktok' && !tiktokAudited) { blockers.push(`tiktok_audit_pending:${key}`); continue; }
        const failures = rows.filter(p => p.status === 'failed' && p.targets?.some(t => t.network === d.network && t.accountId === account.accountId) &&
          now() - Date.parse(p.publishAt) < 24 * HOUR).length;
        if (failures >= 2) { blockers.push(`recent_failures:${key}`); continue; }
        if (laneBlocked) continue;
        accounts.set(key, account);
        hub.destinations.push(d);
      }
      return blockers;
    },
    async upload(bytes, name) {
      const r = await call('/social-hub-agent/media', { method: 'POST', headers: { 'content-type': 'video/mp4', 'x-filename': encodeURIComponent(name) }, body: bytes });
      if (r?.kind !== 'video' || !/^https:\/\//.test(r.url ?? '')) throw new Error('hub_media_unverified');
      return { id: null, url: r.url, createdAt: new Date(now()).toISOString() };
    },
    async mediaReachable(url) {
      try { return [200, 206].includes((await fetchImpl(url, { headers: { Range: 'bytes=0-0' }, redirect: 'error', signal: AbortSignal.timeout(60_000) })).status); }
      catch { return false; }
    },
    async preflight(destination, item) {
      const account = accountOf(destination);
      if (item.draft) throw new Error('hub_has_no_drafts');
      if (!(Date.parse(item.scheduledAt) - now() <= HUB_HORIZON_MS)) throw new Error('hub_slot_too_far_ahead');
      const rows = await own();
      const live = rows.filter(p => LIVE.has(p.status));
      const reject = detail => { throw Object.assign(new Error('metricool_slot_duplicate_or_daily_cap'), { detail }); };
      // One clip goes to one account: the same caption or file on any clipper account is a duplicate.
      if (live.some(p => p.caption === item.caption || p.mediaUrls?.includes(item.mediaUrl))) reject('slot_duplicate_content');
      const day = localDay(new Date(item.scheduledAt));
      // Failed and waiting posts count too: a failed response does not prove that nothing went out.
      const same = rows.filter(p => p.status !== 'cancelled').filter(p => p.targets?.some(t => t.network === destination.network && t.accountId === account.accountId) && localDay(new Date(p.publishAt)) === day);
      if (same.length >= Math.min(HUB_DAILY_CAP, item.dailyLimit ?? HUB_DAILY_CAP)) reject('daily_cap');
      if (same.some(p => localHour(p.publishAt) === localHour(item.scheduledAt))) reject('slot_duplicate');
    },
    async crossAccountPreflight() { /* preflight already reads every clipper account */ },
    async schedule(destination, item) {
      const account = accountOf(destination);
      const saved = await post('/social-hub-agent/posts', { agent: HUB_AGENT, brand: HUB_BRAND, caption: item.caption, mediaKind: 'video', mediaUrls: [item.mediaUrl],
        targets: [{ network: destination.network, accountId: account.accountId }], publishAt: item.scheduledAt,
        expiresAt: new Date(Date.parse(item.scheduledAt) + HUB_MAX_DELAY_MS).toISOString() });
      if (saved?.status === 'pending_approval') hub.stopped = 'hub_brand_not_preapproved';
      return saved?.id && LIVE.has(saved.status) ? { id: saved.id, mediaUrl: null } : null;
    },
    /** Read-only for the queue: never resends. Media is freed two hours after a confirmed publication. */
    async reconcile({ posts, update, report }) {
      const mine = posts.filter(p => p.via === VIA && !p.hubDone);
      if (!mine.length) return;
      const rows = await own();
      for (const p of mine) {
        const row = rows.find(r => r.id === p.metricoolId || r.mediaUrls?.includes(p.mediaUrl));
        const late = now() - Date.parse(p.scheduledAt) > 2 * HOUR;
        const patch = {};
        if (row) Object.assign(patch, { hubStatus: row.status, publicUrl: row.results?.find(r => r.url)?.url ?? null });
        if (['pending_write', 'verification_pending'].includes(p.status)) {
          if (row && LIVE.has(row.status)) Object.assign(patch, { status: 'scheduled', metricoolId: row.id });
          else if (late && row?.status !== 'pending_approval') patch.status = 'not_found';
          if (patch.status) report.counts.reconciled++;
        }
        if (row?.status === 'failed') report.heldReasons.push(`hub_post_failed:${p.destinationKey}`);
        if (late && row?.status === 'published') {
          await post('/social-hub-agent/media/cleanup', { postId: row.id }).then(() => { patch.hubDone = true; }, () => undefined);
        } else if (late && (!row || ['failed', 'cancelled'].includes(row.status))) patch.hubDone = true;
        if (Object.keys(patch).length) await update((s, c) => { const x = c.posts.find(y => y.id === p.id); if (x) Object.assign(x, patch);
          if (patch.status === 'scheduled' && c.clips[p.candidateId]?.status === 'verification_pending') c.clips[p.candidateId].status = 'published'; });
      }
    },
  };
  return hub;
}
