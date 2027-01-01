// Minimal, deterministic ($0) learning loop for the cloud streamer publisher.
//
// Input: the publisher's own post ledger (state.cloudPublish.posts) with observations taken 24-48 h after
// publication: Metricool post analytics, or the Social Hub's readings (hub.observe) while clips go out through it.
// Output, applied on the next run:
//   - hook variant per clip ("title" vs "teaser"): an A/B test per destination evaluated with the
//     existing evaluator (script/clippers-content-learning-ceo.mjs evaluateExperiments: >= 5 samples per
//     arm, >= 20 % median-views lift, no > 10 % completion regression). A supported winner is used
//     80 % of the time; 20 % keeps exploring. No winner: deterministic 50/50 split.
//   - creator boost for selection order: log2 of the creator's median views relative to the
//     destination median (>= 3 observed posts), clamped to [-1, 1].
import { createHash } from 'node:crypto';
import { evaluateExperiments } from './clippers-content-learning-ceo.mjs';
import { canonicalDestinationKey } from './clippers-portfolio-metricool.mjs';

export const HOOK_VARIANTS = Object.freeze(['title', 'teaser']);
export const OBSERVATION_WINDOW = Object.freeze({ minHours: 24, maxHours: 48 });
export const LEARNING_POLICY = Object.freeze({ minimumSamplesPerVariant: 5, minimumWinnerLift: 0.2, exploitShare: 0.8, creatorMinSamples: 3 });

const median = values => {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
// Reviewed finals have distinct provenance; legacy raw-source attribution is not their observer.
const legacyAttribution = post => post?.origin !== 'owner_authorized_external_review';
const bucket = (seed) => parseInt(createHash('sha256').update(String(seed)).digest('hex').slice(0, 8), 16) / 0xffffffff;

/** Posts whose observation is usable for comparison (same 24-48 h window, real views). */
export function observedPosts(posts = []) {
  return posts.filter(p => legacyAttribution(p) && p?.observation && Number.isSafeInteger(p.observation.views) && p.observation.views >= 0 &&
    Number.isFinite(p.observation.ageHours) && p.observation.ageHours >= OBSERVATION_WINDOW.minHours && p.observation.ageHours < OBSERVATION_WINDOW.maxHours &&
    HOOK_VARIANTS.includes(p.hookVariant) && typeof p.destinationKey === 'string');
}

export function computeLearning(posts = [], { now = Date.now(), policy = LEARNING_POLICY } = {}) {
  // Legacy account aliases group with their current destination.
  const usable = observedPosts(posts).map(p => ({ ...p, destinationKey: canonicalDestinationKey(p.destinationKey) }));
  const rows = usable.map(p => ({
    usable: true, experimentId: `streamer-hook:${p.destinationKey}`, experimentVariable: 'hook', experimentVariant: p.hookVariant,
    account: p.destinationKey, lane: 'streamer_clip', language: p.language ?? 'es', windowHours: 24,
    views: p.observation.views, completionRate: Number.isFinite(p.observation.completionRate) ? p.observation.completionRate : null,
  }));
  const experiments = evaluateExperiments(rows, { minimumSamplesPerVariant: policy.minimumSamplesPerVariant, minimumWinnerLift: policy.minimumWinnerLift });
  const hookPreference = {};
  for (const e of experiments) hookPreference[e.experimentId.slice('streamer-hook:'.length)] = e.winner;
  // Creator boost relative to each destination's median.
  const destMedian = new Map();
  for (const key of new Set(usable.map(p => p.destinationKey))) destMedian.set(key, median(usable.filter(p => p.destinationKey === key).map(p => p.observation.views)));
  const ratios = new Map();
  for (const p of usable) {
    const base = destMedian.get(p.destinationKey);
    if (!p.creatorKey || !base) continue;
    ratios.set(p.creatorKey, [...(ratios.get(p.creatorKey) ?? []), p.observation.views / base]);
  }
  const creatorBoost = {};
  for (const [key, list] of ratios) {
    if (list.length < policy.creatorMinSamples) continue;
    const m = median(list);
    creatorBoost[key] = m > 0 ? Math.max(-1, Math.min(1, Math.round(Math.log2(m) * 1000) / 1000)) : -1;
  }
  return { evaluatedAt: new Date(now).toISOString(), samples: usable.length, experiments, hookPreference, creatorBoost, policy: { ...policy } };
}

/** One hook per clip (the text is burned into the video, shared by every destination). */
export function chooseHookVariant(learning, candidateId, policy = LEARNING_POLICY, destinationKey = null) {
  // A clip routed to one account follows that account's own winner; the vote is for clips without one.
  const own = learning?.hookPreference?.[destinationKey];
  const winners = (own ? [own] : destinationKey ? [] : Object.values(learning?.hookPreference ?? {})).filter(v => HOOK_VARIANTS.includes(v));
  const r = bucket(`hook:${candidateId}`);
  if (winners.length) {
    const counts = HOOK_VARIANTS.map(v => [v, winners.filter(w => w === v).length]).sort((a, b) => b[1] - a[1]);
    if (counts[0][1] > counts[1][1]) {
      const best = counts[0][0];
      return { variant: r < policy.exploitShare ? best : HOOK_VARIANTS.find(v => v !== best), mode: r < policy.exploitShare ? 'exploit' : 'explore' };
    }
  }
  return { variant: r < 0.5 ? 'title' : 'teaser', mode: 'ab_test' };
}

export function creatorBoostFor(learning, creatorKey) {
  const v = learning?.creatorBoost?.[creatorKey];
  return Number.isFinite(v) ? v : 0;
}

// ---------- Per-account growth loop (owner plan 2026-11-20, 2-week test) ----------
// Read-only inputs: our post ledger + Metricool whole-account post analytics (7 days, any lane).
//   - weekly views / median per account -> auto-publish flag (median >= 1k) and 6-8 posts/day scale-up;
//   - kill a creator, hook variant or posting hour on an account when its median < 300 after >= 6 posts;
//   - a post above 10k views within 24 h -> 3 more clips from the same stream/creator on that account;
//   - a post above 100k views -> double that creator's share on that account.
import { KILL_MEDIAN_VIEWS, KILL_MIN_POSTS, BREAKOUT_VIEWS_24H, BREAKOUT_FOLLOWUP_CLIPS, MEGA_VIEWS, PAUSE_DAYS, laneForDestinationKey, autoPublishAllowed } from '../shared/clippers-account-lanes.mjs';

export const GROWTH_WINDOW_DAYS = 14;
const DAY = 86_400_000;
const nyHour = at => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date(at)));

/** Latest known views for a ledger post: matched account analytics row (same account, published within 15 min of the slot) or the 24-48 h observation. */
export function latestViews(post, accountPosts = [], { allowTimeFallback = true, exactId: knownId } = {}) {
  if (!legacyAttribution(post)) return null;
  const at = Date.parse(post.observation?.publishedAt ?? post.scheduledAt);
  // A nearby row must never shadow an exact identity; mixed accounts cannot prove which source a time-only row belongs to.
  const exactId = post.observation?.platformPostId ?? knownId;
  const match = exactId ? accountPosts.find(r => r.id === exactId) : allowTimeFallback ? accountPosts.find(r => Math.abs(Date.parse(r.publishedAt) - at) <= 15 * 60_000) : null;
  if (match && Number.isSafeInteger(match.views)) return { views: match.views, ageHours: Number.isFinite(match.actualAgeHours) ? match.actualAgeHours : (Date.parse(match.observedAt ?? '') - Date.parse(match.publishedAt)) / HOUR_MS, platformPostId: match.id, publishedAt: match.publishedAt, ...(match.early !== undefined ? { early: match.early } : {}) };
  if (post.observation && Number.isSafeInteger(post.observation.views)) return { views: post.observation.views, ageHours: post.observation.ageHours, platformPostId: post.observation.platformPostId ?? null, publishedAt: post.observation.publishedAt };
  return null;
}
const HOUR_MS = 3_600_000;

/**
 * `exact` (Social Hub): rows are matched by platform id only, arms are paused on 24-48 h observations only (a clip
 * published an hour ago says nothing about its hook), and a breakout is read from the last reading of the first 24 h.
 */
export function computeGrowth({ posts = [], accountPosts = {}, previous = null, now = Date.now(), override = new Set(), exact = false }) {
  const out = { evaluatedAt: new Date(now).toISOString(), accounts: {}, kills: [], breakouts: [], doubled: [], decisions: [] };
  const reviewedAccounts = new Set(posts.filter(p => !legacyAttribution(p) && typeof p.destinationKey === 'string').map(p => canonicalDestinationKey(p.destinationKey)));
  const legacyPosts = posts.filter(legacyAttribution);
  const recent = legacyPosts.filter(p => p && typeof p.destinationKey === 'string' && ['scheduled', 'published'].includes(p.status) && now - Date.parse(p.scheduledAt) <= GROWTH_WINDOW_DAYS * DAY && Date.parse(p.scheduledAt) <= now);
  const keys = new Set([...Object.keys(accountPosts), ...recent.map(p => canonicalDestinationKey(p.destinationKey))]);
  for (const key of keys) {
    const rows = (accountPosts[key] ?? []).filter(r => Number.isSafeInteger(r?.views) && now - Date.parse(r.publishedAt) <= 7 * DAY);
    const mine = recent.filter(p => canonicalDestinationKey(p.destinationKey) === key).map(p => ({ ...p, latest: latestViews(p, accountPosts[key] ?? [], { allowTimeFallback: !exact && !reviewedAccounts.has(key), exactId: exact ? p.platformPostId : undefined }) })).filter(p => p.latest);
    const mature = new Set(exact ? observedPosts(mine).map(p => p.id) : []);
    const weekly = rows.length ? rows.map(r => r.views) : mine.filter(p => now - Date.parse(p.scheduledAt) <= 7 * DAY).map(p => p.latest.views);
    const account = { lane: laneForDestinationKey(key)?.id ?? null, weeklyPosts: weekly.length, weeklyViews: weekly.reduce((a, b) => a + b, 0), weeklyMedian: median(weekly), source: !rows.length ? 'ledger_observations' : exact ? 'social_hub' : 'metricool_account_analytics' };
    const earned = autoPublishAllowed(account); // also requires source = metricool_account_analytics
    account.scaled = earned; // 6-8 posts/day only once the weekly median really passes 1k (override keeps 5/day)
    account.autoPublish = earned || override.has(key);
    account.autoPublishMode = earned ? 'auto' : account.autoPublish ? 'owner_override' : 'drafts';
    if (exact) { account.autoPublish = true; account.autoPublishMode = 'direct'; } // the hub has no drafts
    out.accounts[key] = account;
    if (earned) out.decisions.push(`autopublish_on:${key}`);
    // Kill arms with a median below 300 after >= 6 posts on this account.
    for (const [arm, pick] of [['creator', p => p.creatorKey], ['hook', p => p.hookVariant], ['slot', p => nyHour(exact ? p.observation?.publishedAt ?? p.scheduledAt : p.scheduledAt)]]) {
      const groups = new Map();
      for (const p of mine) { const v = pick(p); if (v == null || exact && !mature.has(p.id)) continue; const g = groups.get(v) ?? { views: [], last: 0 }; g.views.push(exact ? p.observation.views : p.latest.views); g.last = Math.max(g.last, Date.parse(p.scheduledAt)); groups.set(v, g); }
      for (const [value, { views, last }] of groups) {
        const m = median(views);
        // A pause expires PAUSE_DAYS after the arm's newest post (then it is tried again).
        const expiresAt = new Date(last + PAUSE_DAYS * DAY).toISOString();
        if (views.length >= KILL_MIN_POSTS && m < KILL_MEDIAN_VIEWS && Date.parse(expiresAt) > now) { out.kills.push({ destinationKey: key, arm, value, median: m, posts: views.length, expiresAt }); out.decisions.push(`kill_${arm}:${key}:${value}`); }
      }
    }
    // Breakouts (> 10k within 24 h) and mega posts (> 100k).
    for (const p of mine) {
      const { views, ageHours } = exact ? p.latest.early ?? {} : p.latest;
      if (views > BREAKOUT_VIEWS_24H && Number.isFinite(ageHours) && ageHours <= 24) {
        const prior = (previous?.breakouts ?? []).find(b => b.postId === p.id);
        const detectedAt = prior?.detectedAt ?? out.evaluatedAt;
        const done = legacyPosts.filter(x => x.id !== p.id && canonicalDestinationKey(x.destinationKey) === key && (x.streamKey && x.streamKey === p.streamKey || x.creatorKey === p.creatorKey) && Date.parse(x.attemptedAt ?? x.scheduledAt) >= Date.parse(detectedAt)).length;
        const remaining = Math.max(0, BREAKOUT_FOLLOWUP_CLIPS - done);
        out.breakouts.push({ postId: p.id, destinationKey: key, creatorKey: p.creatorKey, streamKey: p.streamKey ?? null, slotHour: nyHour(p.scheduledAt), views, detectedAt, until: new Date(Date.parse(detectedAt) + DAY).toISOString(), remaining });
        out.decisions.push(`breakout:${key}:${p.creatorKey}`);
      }
      if (p.latest.views > MEGA_VIEWS && !out.doubled.some(d => d.destinationKey === key && d.creatorKey === p.creatorKey)) {
        out.doubled.push({ destinationKey: key, creatorKey: p.creatorKey, views: p.latest.views });
        out.decisions.push(`double_creator:${key}:${p.creatorKey}`);
      }
    }
  }
  out.decisions = [...new Set(out.decisions)].slice(0, 60);
  return out;
}

/** Selection weight for a candidate on its routed account: 0 = killed, 2 = doubled creator, +breakout stream. */
export function growthWeight(growth, { destinationKey, creatorKey, streamKey }, now = Date.now()) {
  if (!growth) return { weight: 1, killed: false, breakout: false };
  const live = k => !k.expiresAt || Date.parse(k.expiresAt) > now;
  if ((growth.kills ?? []).some(k => k.destinationKey === destinationKey && k.arm === 'creator' && k.value === creatorKey && live(k))) return { weight: 0, killed: true, breakout: false };
  const breakout = (growth.breakouts ?? []).some(b => b.destinationKey === destinationKey && b.remaining > 0 && Date.parse(b.until) > now && ((streamKey && b.streamKey === streamKey) || b.creatorKey === creatorKey));
  const doubled = (growth.doubled ?? []).some(d => d.destinationKey === destinationKey && d.creatorKey === creatorKey);
  return { weight: (doubled ? 2 : 1) + (breakout ? 3 : 0), killed: false, breakout };
}
const livePause = (k, now) => !k.expiresAt || Date.parse(k.expiresAt) > now;
export const killedHooks = (growth, destinationKey, now = Date.now()) => (growth?.kills ?? []).filter(k => k.destinationKey === destinationKey && k.arm === 'hook' && livePause(k, now)).map(k => k.value);
export const killedHours = (growth, destinationKey, now = Date.now()) => (growth?.kills ?? []).filter(k => k.destinationKey === destinationKey && k.arm === 'slot' && livePause(k, now)).map(k => Number(k.value));
export const promotedHours = (growth, destinationKey, now = Date.now()) => (growth?.breakouts ?? []).filter(b => b.destinationKey === destinationKey && Date.parse(b.until) > now).map(b => b.slotHour);

// ---------- Hours learned from our own results (Social Hub: three clips per account and day) ----------
export const HOUR_MIN_SAMPLES = 5;
export const HOUR_EXPLORE_SHARE = 0.6; // of days, one of the three places tries another hour: about 20 % of clips

/** Median 24-48 h views per New York hour on one account, best first. Only hours with enough clips. */
export function hourResults(posts, destinationKey) {
  const groups = new Map();
  for (const p of observedPosts(posts)) if (canonicalDestinationKey(p.destinationKey) === destinationKey) { const h = nyHour(p.observation.publishedAt ?? p.scheduledAt); groups.set(h, [...(groups.get(h) ?? []), p.observation.views]); }
  return [...groups].map(([hour, views]) => ({ hour, median: median(views), samples: views.length })).filter(r => r.samples >= HOUR_MIN_SAMPLES).sort((a, b) => b.median - a.median || a.hour - b.hour);
}

/**
 * Hours of one account for one day. `hours` are the ones allowed (paused ones already out). Until every hour has
 * enough results the least measured ones rotate, so all get measured; then the best ones lead and one place keeps
 * exploring on some days. Same day and data, same answer. When a chosen hour has passed unused, the next best one
 * still ahead takes its place: the daily cap decides how many go out, not this.
 */
export function learnedHours({ posts = [], destinationKey, day, hours, cap, first = [], notBefore = -1, taken = [] }) {
  const results = hourResults(posts, destinationKey), best = results.map(r => r.hour).filter(h => hours.includes(h));
  const spin = [...hours].sort((a, b) => bucket(`hour:${destinationKey}:${day}:${a}`) - bucket(`hour:${destinationKey}:${day}:${b}`));
  const rest = spin.filter(h => !best.includes(h));
  const trying = rest.length ? rest : spin.filter(h => best.indexOf(h) >= cap - 1);
  const explore = rest.length > 0 || bucket(`explore:${destinationKey}:${day}`) < HOUR_EXPLORE_SHARE;
  const lead = explore ? [...best.slice(0, Math.max(0, cap - 1)), ...trying.slice(0, 1)] : best;
  const order = [...new Set([...first, ...lead, ...best, ...spin])];
  const free = h => h >= notBefore && !taken.includes(h);
  const slots = order.slice(0, cap).filter(free);
  for (const h of order) if (slots.length < cap - taken.length && free(h) && !slots.includes(h)) slots.push(h);
  return { slots: slots.slice(0, Math.max(0, cap - taken.length)).sort((a, b) => a - b), source: best.length ? 'own_results' : 'exploring' };
}

// ---------- Weekly summary for the owner (plain Spanish, stored in the ledger, no message sent) ----------
const HOOK_ES = { title: 'con el título', teaser: 'con intriga' };
const line = (label, parts, none) => { const t = `${label}: ${parts.length ? parts.join('; ') : none}.`; return t.length > 160 ? `${t.slice(0, 158).replace(/;[^;]*$/, '')}…` : t; };

/** Monday (New York) of the week of `now`: one summary per week. */
export function weekKey(now) {
  const d = new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(now))}T12:00:00Z`);
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
}

/** What worked, what was dropped and what changes by itself. Only facts the learning and growth steps already apply. */
export function weeklySummary({ posts = [], learning, growth, creatorName = k => k, now = Date.now() }) {
  const at = p => Date.parse(p.scheduledAt), acct = k => `@${String(k).split(':')[2] ?? k}`;
  const week = posts.filter(p => legacyAttribution(p) && ['scheduled', 'published'].includes(p.status) && at(p) <= now && at(p) > now - 7 * DAY);
  const waiting = week.filter(p => p.hubStatus === 'draft_sent').length;
  const measured = observedPosts(week), keys = [...new Set(posts.filter(legacyAttribution).map(p => canonicalDestinationKey(p.destinationKey ?? '')))].filter(Boolean).sort();
  const hooks = Object.entries(learning?.hookPreference ?? {}).filter(([, v]) => v);
  const hours = keys.map(k => [k, hourResults(posts, k)]).filter(([, r]) => r.length > 1 && r[0].median >= (1 + LEARNING_POLICY.minimumWinnerLift) * median(r.map(x => x.median))); // a tie is not a best hour
  const boosts = Object.entries(learning?.creatorBoost ?? {}).sort((a, b) => b[1] - a[1]);
  const kills = (growth?.kills ?? []).filter(k => !k.expiresAt || Date.parse(k.expiresAt) > now);
  const what = k => k.arm === 'creator' ? creatorName(k.value) : k.arm === 'hook' ? `gancho ${HOOK_ES[k.value] ?? k.value}` : `las ${k.value}:00`;
  return { week: weekKey(now), at: new Date(now).toISOString(), lines: [
    line('Semana de clips', [`${week.length - waiting} publicados, ${measured.length} medidos a las 24-48 h`, ...(measured.length ? [`mediana ${Math.round(median(measured.map(p => p.observation.views)))} vistas`] : []), ...(waiting ? [`${waiting} borradores en TikTok por publicar`] : []), 'no se mide cuánto del video ven'], ''),
    line('Funcionó', [...hooks.map(([k, v]) => `gancho ${HOOK_ES[v] ?? v} en ${acct(k)}`), ...hours.map(([k, r]) => `las ${r[0].hour}:00 en ${acct(k)}`), ...boosts.filter(([, b]) => b >= 0.3).slice(0, 2).map(([k]) => `clips de ${creatorName(k)}`)], 'todavía no hay clips medidos suficientes para decidir'),
    line('En pausa', kills.slice(0, 5).map(k => `${what(k)} en ${acct(k.destinationKey)}`), 'nada'),
    line('Cambia solo', [...hooks.map(([k, v]) => `8 de cada 10 clips de ${acct(k)} ${HOOK_ES[v] ?? v}`), ...hours.map(([k, r]) => `${acct(k)} sale primero a las ${r.slice(0, 2).map(x => `${x.hour}:00`).join(' y ')}`)], 'sigue probando ganchos y horas para poder comparar'),
  ] };
}
