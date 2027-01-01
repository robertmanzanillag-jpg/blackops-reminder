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
const LIVE = new Set(['scheduled', 'publishing', 'published', 'partially_published', 'draft_sent']);
export const HUB_PENDING_DRAFTS = 5; // TikTok's own limit: drafts not published yet, per account, in any 24 hours
const VIA = 'social_hub';
const DAY = 24 * HOUR;
const count = v => Number.isSafeInteger(v) && v >= 0 ? v : null;

/**
 * The hub row of one of our posts, or null. Identity only: the hub's own post id, the network and the account the
 * clip was sent to. Two rows, another account or a missing id never count, and the time is never used to match.
 */
export function hubRowFor(post, destination, account, rows) {
  if (!post?.metricoolId || !account?.accountId) return null;
  const mine = rows.filter(r => r?.hubPostId === post.metricoolId && r.network === destination.network && r.accountId === account.accountId);
  return mine.length === 1 && mine[0].externalId && Number.isFinite(Date.parse(mine[0].publishedAt ?? '')) ? mine[0] : null;
}

/** Readings with a real age and real views, oldest first. */
export function hubReadings(row) {
  const from = Date.parse(row.publishedAt);
  return (row.snapshots ?? []).filter(s => count(s?.views) !== null).map(s => ({ ...s, ageHours: (Date.parse(s.capturedAt) - from) / HOUR }))
    .filter(s => Number.isFinite(s.ageHours) && s.ageHours >= 0).sort((a, b) => a.ageHours - b.ageHours);
}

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
  let connected = [], features = [];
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
    destinations: [], stopped: null, tickError: null,
    /** Read-only. Returns the reasons that keep each destination (or the whole lane) from publishing. */
    async ready(destinations, { tiktokAudited = false } = {}) {
      const header = { value: '' };
      connected = await call('/social-hub-agent/accounts', { features: header });
      features = header.value.split(',').map(f => f.trim());
      // The hub sleeps between visits: this request gives it the time to publish what is due and to read its metrics.
      if (features.includes('post-metrics')) await post('/social-hub-agent/tick', {}).then(() => { hub.tickError = null; }, e => { hub.tickError = String(e?.message ?? e).slice(0, 40); });
      const rows = await own();
      const blockers = [];
      hub.destinations = [];
      accounts.clear();
      if (rows.some(p => p.status === 'pending_approval')) blockers.push('hub_brand_not_preapproved');
      if (rows.some(p => p.status === 'scheduled' && !p.held && now() - Date.parse(p.publishAt) > 2 * HOUR)) blockers.push('hub_not_publishing');
      // An older hub would accept the expiry field and ignore it.
      if (!features.includes('post-expiry')) blockers.push('hub_update_required');
      const laneBlocked = blockers.length > 0;
      for (const d of destinations) {
        const key = destinationKey(d), account = hubAccountFor(d, connected);
        if (!account) { blockers.push(`account_not_connected:${key}`); continue; }
        // An unaudited TikTok app can only post privately. That is never treated as publishing. With the hub's own switch on,
        // the clip goes as a draft to the account's TikTok inbox instead, and the owner publishes it there.
        const inbox = d.network === 'tiktok' && !tiktokAudited && features.includes('tiktok-inbox');
        if (d.network === 'tiktok' && !tiktokAudited && !inbox) { blockers.push(`tiktok_audit_pending:${key}`); continue; }
        const failures = rows.filter(p => p.status === 'failed' && p.targets?.some(t => t.network === d.network && t.accountId === account.accountId) &&
          now() - Date.parse(p.publishAt) < 24 * HOUR).length;
        if (failures >= 2) { blockers.push(`recent_failures:${key}`); continue; }
        const waiting = rows.filter(p => (p.status === 'draft_sent' || p.results?.some(r => r.unconfirmed)) && p.targets?.some(t => t.network === d.network && t.accountId === account.accountId && t.options?.delivery === 'inbox') &&
          now() - Date.parse(p.publishAt) < DAY).length;
        if (inbox && waiting >= HUB_PENDING_DRAFTS) { blockers.push(`drafts_waiting:${key}`); continue; }
        if (laneBlocked) continue;
        accounts.set(key, { ...account, options: inbox ? { delivery: 'inbox' } : d.network === 'facebook' ? { format: 'reel' } : undefined });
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
      const live = rows.filter(p => LIVE.has(p.status) || p.results?.some(r => r.unconfirmed)); // unconfirmed: it may be live
      const reject = detail => { throw Object.assign(new Error('metricool_slot_duplicate_or_daily_cap'), { detail }); };
      // One clip goes to one account: the same caption or file on any clipper account is a duplicate.
      if (live.some(p => p.caption === item.caption || p.mediaUrls?.includes(item.mediaUrl))) reject('slot_duplicate_content');
      const day = localDay(new Date(item.scheduledAt));
      // Failed and waiting posts count too: a failed response does not prove that nothing went out.
      const same = rows.filter(p => p.status !== 'cancelled').filter(p => p.targets?.some(t => t.network === destination.network && t.accountId === account.accountId) && localDay(new Date(p.publishAt)) === day);
      if (same.length >= Math.min(HUB_DAILY_CAP, item.dailyLimit ?? HUB_DAILY_CAP)) reject('daily_cap');
      if (same.some(p => localHour(p.publishAt) === localHour(item.scheduledAt))) reject('slot_duplicate');
    },
    /** When the owner connected this account in the hub (null if it is not connected). */
    connectedAt: destination => hubAccountFor(destination, connected)?.connectedAt ?? null,
    async crossAccountPreflight() { /* preflight already reads every clipper account */ },
    async schedule(destination, item) {
      const account = accountOf(destination);
      const saved = await post('/social-hub-agent/posts', { agent: HUB_AGENT, brand: HUB_BRAND, caption: item.caption, mediaKind: 'video', mediaUrls: [item.mediaUrl],
        targets: [{ network: destination.network, accountId: account.accountId, ...(account.options ? { options: account.options } : {}) }], publishAt: item.scheduledAt,
        expiresAt: new Date(Date.parse(item.scheduledAt) + HUB_MAX_DELAY_MS).toISOString() });
      if (saved?.status === 'pending_approval') hub.stopped = 'hub_brand_not_preapproved';
      return saved?.id && LIVE.has(saved.status) ? { id: saved.id, mediaUrl: null } : null;
    },
    /**
     * Brings the results of our own posts back to the ledger. `observation` is the reading taken between 24 and 48 h
     * after publication (the earliest one, so every clip is compared at a similar age), never the newest one. A
     * reading taken later is kept with its real age and the learning step ignores it.
     * Returns the newest reading of every post by account, for the growth rules.
     */
    async observe({ posts, update, report }) {
      const miss = reason => { const k = `hubNotMeasured_${reason}`; report.counts[k] = (report.counts[k] ?? 0) + 1; };
      const mine = posts.filter(p => p.via === VIA && p.metricoolId && ['scheduled', 'published'].includes(p.status) && now() - Date.parse(p.scheduledAt) < 14 * DAY);
      const latest = {};
      if (hub.tickError) report.heldReasons.push(`hub_tick:${hub.tickError.replace(/[^A-Za-z0-9_]/g, '_')}`);
      if (!mine.length) return latest;
      if (!features.includes('post-metrics')) { report.heldReasons.push('hub_metrics_update_required'); return latest; }
      const rows = await call(`/social-hub-agent/metrics?agent=${HUB_AGENT}&history=1&days=14`);
      if (!Array.isArray(rows)) throw new Error('hub_metrics_unverified');
      const found = [];
      for (const p of mine) {
        const sentAt = Date.parse(p.scheduledAt), age = (now() - sentAt) / HOUR;
        if (age < 0) continue;
        if (p.hubStatus === 'draft_sent') { miss('draft_not_published'); continue; } // nobody can see it: nothing to learn yet
        const row = hubRowFor(p, p.destination, hubAccountFor(p.destination, connected), rows);
        const readings = row ? hubReadings(row) : [];
        const last = readings.at(-1);
        if (last) {
          const first24 = readings.filter(s => s.ageHours <= 24).at(-1) ?? null;
          (latest[p.destinationKey] ??= []).push({ id: String(row.externalId), views: last.views, publishedAt: row.publishedAt, observedAt: last.capturedAt, actualAgeHours: last.ageHours,
            early: first24 && { views: first24.views, ageHours: first24.ageHours } });
        }
        const patch = row && p.platformPostId !== String(row.externalId) ? { platformPostId: String(row.externalId) } : {};
        if (!p.observation && !p.observationGaveUp && age >= 24) {
          const due = readings.find(s => s.ageHours >= 24 && s.ageHours < 48) ?? (age >= 48 ? readings.find(s => s.ageHours >= 48 && s.ageHours < 7 * 24) : null);
          if (due) patch.observation = { views: due.views, completionRate: null, likes: count(due.likes), comments: count(due.comments), shares: count(due.shares), saves: count(due.saves),
            observedAt: due.capturedAt, publishedAt: row.publishedAt, platformPostId: String(row.externalId), ageHours: Math.round(due.ageHours * 100) / 100, source: VIA };
          else {
            const reason = !row ? 'post_not_identified' : row.snapshots?.length && !readings.length ? 'views_not_reported' : 'no_reading_yet';
            miss(reason);
            // Counted from when it was really published: a draft may wait for days.
            if ((row ? now() - Date.parse(row.publishedAt) : age * HOUR) >= 8 * DAY) patch.observationGaveUp = { at: new Date(now()).toISOString(), reason };
          }
        }
        if (Object.keys(patch).length) found.push([p.id, patch]);
      }
      if (found.length) await update((s, c) => {
        for (const [id, patch] of found) { const x = c.posts.find(y => y.id === id); if (!x || x.observation && patch.observation) continue; Object.assign(x, patch); if (patch.observation) report.counts.observed++; }
      });
      return latest;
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
        if (row?.status === 'draft_sent') { // the file is freed once TikTok has it; the post is followed until the owner publishes it
          if (!p.mediaFreed && late) await post('/social-hub-agent/media/cleanup', { postId: row.id }).then(() => { patch.mediaFreed = true; }, () => undefined);
          if (now() - Date.parse(p.scheduledAt) > 14 * DAY) patch.hubDone = true;
        } else if (late && row?.status === 'published') {
          await post('/social-hub-agent/media/cleanup', { postId: row.id }).then(() => { patch.hubDone = true; }, () => undefined);
        } else if (late && (!row || ['failed', 'cancelled'].includes(row.status))) patch.hubDone = true;
        if (Object.keys(patch).length) await update((s, c) => { const x = c.posts.find(y => y.id === p.id); if (x) Object.assign(x, patch);
          if (patch.status === 'scheduled' && c.clips[p.candidateId]?.status === 'verification_pending') c.clips[p.candidateId].status = 'published'; });
      }
    },
  };
  return hub;
}
