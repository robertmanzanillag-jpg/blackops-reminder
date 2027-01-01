// Social Hub scheduler: queue, approval gate, publishing with retries, best-time picker.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { checkedSocialFetch, mediaProblem } from "./checked-media";
import { KONG_STANDING_YES, KONG_TEAM } from "@shared/social-hub";
import {
  engagementOf,
  validateSocialPost,
  type SocialMetricSnapshot,
  type SocialNetwork,
  type SocialPost,
  type SocialPostHistory,
  type SocialPostInput,
  type SocialPostStatus,
} from "@shared/social-hub";
import { COLLECTORS, collectPostMetrics, instagramPostByCode, summarizeMetrics, tiktokVideoId } from "./analytics";
import { isKongAccount } from "./kong-accounts";
import { kvClaim, kvGet, kvMergeWith, kvPeek, kvRefresh, kvSet, kvSettle } from "./persist";
import { SOCIAL_PROVIDERS, SocialPublishError, TIKTOK_PENDING_DRAFTS, YOUTUBE_DAILY_UPLOAD_CAP, type FetchLike, type SocialAccountCredential, type SocialCredentialStore, type SocialProvider } from "./providers";

export interface SocialHubStore {
  load(): SocialHubState;
  save(state: SocialHubState): void;
  // Only for a store shared by several copies of the server.
  /** Reads the queue again, as another copy may have left it. */
  refresh?(): Promise<void>;
  /** Null: this copy publishes. Otherwise what the copy that took it wrote. */
  claim?(key: string, value: string): Promise<string | null>;
  settle?(key: string, value: string): Promise<void>;
  peek?(key: string): Promise<string | null>;
}

export interface SocialHubState {
  posts: SocialPost[];
  metrics: SocialMetricSnapshot[];
  /** Last collection, kept with the queue so a restart does not lose the count. */
  metricsAttemptedAt?: string;
}

/** Metrics are read every 6 hours to stay inside API quotas. */
export const METRICS_EVERY_MS = 6 * 3_600_000;

const UNCONFIRMED = "sin confirmar: se envió y no se sabe si salió. No se repite. Míralo en la red antes de volver a crearlo.";
/**
 * The older server kept a lost answer as a plain failure, the same as a refusal. A failure that was sent at least once and
 * carries no proof that it stayed here (this version always leaves it) is therefore unconfirmed: it may be live.
 */
function distrust(state: SocialHubState): SocialHubState {
  for (const p of state.posts) for (const r of p.results ?? []) if (r.status === "failed" && r.attempts > 0 && !r.unconfirmed && r.notSent !== r.attempts)
    Object.assign(r, { unconfirmed: true, error: `${UNCONFIRMED}${r.error ? ` (${r.error})` : ""}`.slice(0, 300) });
  return state;
}
/** A scheduled post later than this never goes out by itself: a server that slept for days must not empty an old queue. */
export const LATE_MS = 24 * 3_600_000;
const HELD_LATE = "Detenido: su hora pasó hace más de 24 horas y no sale solo. Muévelo a otra hora, publícalo ahora o cancélalo.";
/** KONG goes out only with the owner's own yes: one that an older list approved by itself waits for him. */
const HELD_KONG = "Detenido: KONG no sale sin tu sí. Publícalo ahora o cancélalo.";
/** What may be asked for again: it surely did not go out. */
const canRetry = (p: SocialPost) => p.results.some((r) => (r.status === "failed" || r.status === "pending") && !r.unconfirmed);
/** After this, a publication that another copy started and never finished is called unconfirmed. */
const CLAIM_WAIT_MS = 15 * 60_000;

/** What the whole post is, from each network's result. A draft is never called published. */
function statusOf(results: SocialPost["results"]): SocialPostStatus {
  const n = (s: string) => results.filter((r) => r.status === s).length;
  return n("published") === results.length ? "published" : n("published") ? "partially_published" : n("draft") ? "draft_sent" : "failed";
}

/**
 * One per publication: a post that is asked for again has more attempts, another time or more finished tries. The tries
 * are needed because a network whose account was not connected counts no attempt, and it must be possible to ask again.
 */
const claimOf = (p: SocialPost) => `publish:${p.id}:${p.publishAt}:${p.results.reduce((n, r) => n + r.attempts, 0)}:${p.tries ?? 0}`;

/** It may be live and nobody can tell: what did not surely go out is left as unconfirmed, and is never sent again. */
function leaveUnconfirmed(p: SocialPost) {
  for (const r of p.results) if (r.status !== "published" && r.status !== "draft") Object.assign(r, { status: "failed", unconfirmed: true, error: UNCONFIRMED, triedAt: p.startedAt ?? r.triedAt });
  p.status = statusOf(p.results);
  p.tries = (p.tries ?? 0) + 1;
  delete p.claim;
}

const parseState = (raw: string | null): SocialHubState => { try { return distrust(JSON.parse(raw ?? "") ?? { posts: [], metrics: [] }); } catch { return { posts: [], metrics: [] }; } };
// When two copies changed the same post, what really happened wins over what was planned, and a cancellation over sending it.
const RANK: Record<SocialPostStatus, number> = { draft: 0, pending_approval: 0, scheduled: 1, publishing: 2, cancelled: 3, draft_sent: 4, failed: 5, partially_published: 6, published: 7 };
const METRICS_KEPT = 20_000;

/** Joins the queue of two copies of the server, post by post, from the last version that both knew. */
export function mergeHubStates(baseRaw: string | null, oursRaw: string, theirsRaw: string): string {
  const base = parseState(baseRaw), ours = parseState(oursRaw), theirs = parseState(theirsRaw);
  const text = (v: unknown) => JSON.stringify(v), before = new Map(base.posts.map((p) => [p.id, text(p)])), mine = new Map(ours.posts.map((p) => [p.id, p]));
  const known = new Set(theirs.posts.map((p) => p.id)), old = new Set(base.metrics.map(text)), there = new Set(theirs.metrics.map(text));
  const posts = theirs.posts.map((t) => {
    const o = mine.get(t.id), b = before.get(t.id);
    if (!o || text(o) === b) return t;
    if (o.held && !t.held && o.status === t.status) return t; // moved by the owner in the other copy while this one held it
    return text(t) === b || RANK[o.status] >= RANK[t.status] ? o : t;
  });
  const metricsAttemptedAt = [ours.metricsAttemptedAt, theirs.metricsAttemptedAt].filter(Boolean).sort().at(-1);
  return text({ ...theirs, ...(metricsAttemptedAt ? { metricsAttemptedAt } : {}), posts: [...posts, ...ours.posts.filter((p) => !known.has(p.id))],
    metrics: [...theirs.metrics, ...ours.metrics.filter((m) => !old.has(text(m)) && !there.has(text(m)))].slice(-METRICS_KEPT) });
}

/** Durable store (Postgres on Replit, file locally) via ./persist. Requires hydrateSocialHub() at startup. */
export function persistentSocialHubStore(key = "state"): SocialHubStore {
  kvMergeWith(key, mergeHubStates);
  return {
    load() {
      const raw = kvGet(key);
      if (!raw) return { posts: [], metrics: [] };
      try { return JSON.parse(raw); } catch { return { posts: [], metrics: [] }; }
    },
    save(state) { kvSet(key, JSON.stringify(state)); },
    refresh: () => kvRefresh(key),
    claim: (k, value) => kvClaim(`${key}:${k}`, value),
    settle: (k, value) => kvSettle(`${key}:${k}`, value),
    peek: (k) => kvPeek(`${key}:${k}`),
  };
}

/** Plain file store (local scripts only — Replit wipes files on redeploy). */
export function fileSocialHubStore(path = process.env.SOCIAL_HUB_STATE_PATH ?? "data/social-hub/state.json"): SocialHubStore {
  return {
    load() {
      if (!existsSync(path)) return { posts: [], metrics: [] };
      try { return JSON.parse(readFileSync(path, "utf8")); } catch { return { posts: [], metrics: [] }; }
    },
    save(state) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, JSON.stringify(state, null, 2));
      renameSync(tmp, path);
    },
  };
}

export function memorySocialHubStore(initial: SocialHubState = { posts: [], metrics: [] }): SocialHubStore {
  let state = structuredClone(initial);
  return { load: () => structuredClone(state), save: (s) => { state = structuredClone(s); } };
}

export interface SocialHubOptions {
  store: SocialHubStore;
  credentials: SocialCredentialStore;
  fetchImpl?: FetchLike;
  providers?: Partial<Record<SocialNetwork, SocialProvider>>;
  now?: () => Date;
  /** Brands Robert pre-approved for agent auto-posting (SOCIAL_HUB_AUTO_APPROVE_BRANDS). Default: none. */
  autoApproveBrands?: string[];
  /** KONG's accounts as they are connected now. Without it, only the ones that the code knows. */
  isKong?: (network: SocialNetwork, accountId: string) => boolean;
  /** Last look right before a post goes out. A reason = it waits, and is looked at again on the next visit. */
  guard?: (post: SocialPost) => Promise<string | null>;
  /** Global kill switch: SOCIAL_HUB_PUBLISHING_ENABLED must be "true" to post externally. */
  publishingEnabled?: boolean;
  maxAttempts?: number;
}

// Sensible defaults (local time hours) when there is no history yet.
const DEFAULT_BEST_HOURS: Record<SocialNetwork, number[]> = {
  facebook: [13, 19], instagram: [12, 19, 21], threads: [9, 20], tiktok: [19, 21, 22],
  youtube: [15, 18], x: [9, 12, 17], linkedin: [8, 12], reddit: [8, 20],
};

export class SocialHub {
  private providers: Record<SocialNetwork, SocialProvider>;
  private fetchImpl: FetchLike;
  private now: () => Date;
  private running = false;
  private collecting: Promise<unknown> | null = null;

  private opts: SocialHubOptions;

  constructor(opts: SocialHubOptions) {
    this.opts = opts;
    this.providers = { ...SOCIAL_PROVIDERS, ...(opts.providers ?? {}) } as Record<SocialNetwork, SocialProvider>;
    this.fetchImpl = checkedSocialFetch(opts.fetchImpl ?? fetch);
    this.now = opts.now ?? (() => new Date());
  }

  /** By its brand or by where it goes: the brand is only a word that whoever makes the post writes. */
  private ofKong(p: Pick<SocialPostInput, "brand" | "targets">): boolean {
    return p.brand.trim().toLowerCase() === "kong" || p.targets.some((t) => isKongAccount(t.network, t.accountId) || !!this.opts.isKong?.(t.network, t.accountId));
  }

  private kongWithoutYes(p: SocialPost): boolean {
    return p.createdBy !== "robert" && p.approvedBy !== "robert" && !(p.createdBy === KONG_TEAM && p.approvedBy === KONG_STANDING_YES) && this.ofKong(p);
  }

  private load(): SocialHubState {
    return distrust(this.opts.store.load());
  }

  list(filter?: { status?: SocialPostStatus; brand?: string }): SocialPost[] {
    return this.load().posts
      .filter((p) => (!filter?.status || p.status === filter.status) && (!filter?.brand || p.brand === filter.brand))
      .sort((a, b) => a.publishAt.localeCompare(b.publishAt));
  }

  get(id: string): SocialPost | undefined {
    return this.load().posts.find((p) => p.id === id);
  }

  /**
   * Entry point for Robert, la fábrica and la oficina. With an `id` (only from inside this server) asking twice gives the
   * same post, also from two copies of the server: whoever asks again after a lost answer cannot make a second one.
   */
  create(input: SocialPostInput, id?: string): SocialPost {
    const known = id ? this.get(id) : undefined;
    if (known) return known;
    const problems = validateSocialPost(input);
    const issue = mediaProblem(input.mediaUrls);
    if (issue) problems.push(issue);
    if (problems.length) throw new SocialHubValidationError(problems);
    const state = this.load();
    const publishAt = !input.publishAt || input.publishAt === "best"
      ? this.bestTime(input.targets.map((t) => t.network), state.metrics).toISOString()
      : new Date(input.publishAt).toISOString();
    const byRobert = input.createdBy === "robert";
    // Nothing of KONG goes out without the owner's yes, whatever the list says.
    const preApproved = !this.ofKong(input) && (this.opts.autoApproveBrands ?? []).includes(input.brand);
    const post: SocialPost = {
      ...input,
      id: id ?? randomUUID(),
      publishAt,
      createdAt: this.now().toISOString(),
      status: byRobert || preApproved ? "scheduled" : "pending_approval",
      approvedBy: byRobert ? "robert" : preApproved ? "auto:brand-allowlist" : undefined,
      results: input.targets.map((t) => ({ network: t.network, accountId: t.accountId, status: "pending", attempts: 0 })),
    };
    state.posts.push(post);
    this.opts.store.save(state);
    return post;
  }

  approve(id: string, by = "robert"): SocialPost {
    return this.mutate(id, (p) => {
      if (p.status !== "pending_approval") throw new Error(`No se puede aprobar un post en estado ${p.status}`);
      if (this.expired(p)) throw new Error("El post venció (expiresAt) y no se publica tarde.");
      p.status = "scheduled";
      p.approvedBy = by;
    });
  }

  cancel(id: string): SocialPost {
    return this.mutate(id, (p) => {
      if (p.status === "draft_sent") throw new Error("El borrador ya está en la bandeja de TikTok. Bórralo allí.");
      if (p.status === "published" || p.status === "publishing") throw new Error("Ya se publicó o se está publicando.");
      p.status = "cancelled";
    });
  }

  /**
   * Takes back a post that has not started, for whoever is going to change it. It uses up the post's only turn to go out, so
   * no copy of the server can start it later, not even one that has it and did not save it yet. False: it already started.
   */
  async withdraw(id: string, planned: Pick<SocialPost, "publishAt" | "targets">): Promise<boolean> {
    await this.opts.store.refresh?.();
    const p = this.get(id);
    if (p && !["scheduled", "pending_approval", "cancelled"].includes(p.status)) return false;
    const pending = planned.targets.map((t) => ({ network: t.network, accountId: t.accountId, status: "pending" as const, attempts: 0 }));
    const key = claimOf(p ?? { id, publishAt: new Date(planned.publishAt).toISOString(), results: pending } as unknown as SocialPost);
    const outcome = { at: this.now().toISOString(), status: "cancelled", results: p?.results ?? pending, tries: (p?.tries ?? 0) + 1 };
    const taken = await this.opts.store.claim?.(key, JSON.stringify(outcome)) ?? null;
    if (taken !== null) { try { if (JSON.parse(taken).status !== "cancelled") return false; } catch { return false; } }
    const now = this.get(id);
    if (now && now.status !== "cancelled") this.mutate(id, (x) => { x.status = "cancelled"; });
    return true;
  }

  reschedule(id: string, publishAt: string): SocialPost {
    return this.mutate(id, (p) => {
      if (!["scheduled", "pending_approval", "failed", "draft"].includes(p.status)) throw new Error(`No se puede mover un post en estado ${p.status}`);
      const left = p.results.filter((r) => r.status !== "published");
      if (left.length && left.every((r) => r.unconfirmed)) throw new Error("Quedó sin confirmar: puede estar publicado. Míralo en la red; si no salió, crea un post nuevo.");
      p.publishAt = new Date(publishAt).toISOString();
      delete p.held;
      delete p.recheck;
      if (p.status === "failed") p.status = "scheduled";
    });
  }

  recordMetrics(snapshots: SocialMetricSnapshot[]) {
    const state = this.load();
    state.metrics.push(...snapshots);
    if (state.metrics.length > METRICS_KEPT) state.metrics = state.metrics.slice(-METRICS_KEPT);
    this.opts.store.save(state);
  }

  /** Pulls fresh metrics for posts published in the last `days` days and stores them. */
  async collectMetrics(days = 30): Promise<{ collected: number; errors: string[] }> {
    const since = new Date(this.now().getTime() - days * 86_400_000).toISOString();
    await this.resolvePublicIds(since);
    const posts = this.publishedSince(since);
    const { snapshots, errors } = await collectPostMetrics(posts, (n, a) => this.opts.credentials.get(n, a), this.fetchImpl, this.now(), this.collectors());
    if (snapshots.length) this.recordMetrics(snapshots);
    return { collected: snapshots.length, errors };
  }

  /** Reads a post that the owner made inside the app, by what its link says of it. Nothing is stored here. An error = it could not be read. */
  async readByHand(network: "tiktok" | "instagram", accountId: string, ref: string): Promise<SocialMetricSnapshot> {
    const cred = await this.opts.credentials.get(network, accountId); if (!cred) throw new Error(`${network}: cuenta sin conectar`);
    const post = network === "instagram" ? await instagramPostByCode(ref, cred, this.fetchImpl) : { id: ref }; if (!post) throw new Error(`${network}: no está entre los posts de la cuenta`);
    return { network, accountId, externalId: post.id, capturedAt: this.now().toISOString(), ...post.publishedAt ? { publishedAt: post.publishedAt } : {}, ...await this.collectors()[network](post.id, cred, this.fetchImpl) };
  }

  private collectors() {
    const out = { ...COLLECTORS };
    for (const p of Object.values(this.providers)) if (p.metrics) out[p.network] = p.metrics;
    return out;
  }

  private publishedSince(since: string): SocialPost[] {
    return this.load().posts.filter((p) => (p.status === "published" || p.status === "partially_published") && p.publishAt >= since);
  }

  /** Asks only about drafts that wait in the owner's inbox: whether they were published or refused. */
  async checkDrafts(): Promise<void> {
    await this.resolvePublicIds(new Date(this.now().getTime() - 30 * 86_400_000).toISOString(), true);
  }

  /** Turns the job id into the public one, and corrects what the network refused after accepting it. A draft becomes published only here. */
  private async resolvePublicIds(since: string, draftsOnly = false) {
    const wanted = this.load().posts.filter((p) => p.publishAt >= since && (p.status === "draft_sent" || p.status === "published" || p.status === "partially_published"));
    for (const post of wanted) for (const r of post.results) {
      if (draftsOnly && r.status !== "draft") continue;
      const resolve = this.providers[r.network].resolvePost;
      if (!resolve || (r.status !== "published" && r.status !== "draft") || !r.externalId || r.postId || tiktokVideoId(r.externalId)) continue;
      const cred = await this.opts.credentials.get(r.network, r.accountId);
      if (!cred) continue;
      const found = await resolve(r.externalId, cred, this.fetchImpl).catch(() => null);
      if (!found?.postId && !found?.failed && !found?.live && !found?.inbox) continue;
      this.mutate(post.id, (p) => {
        const x = p.results.find((y) => y.network === r.network && y.accountId === r.accountId && y.externalId === r.externalId);
        if (!x) return;
        if (found.failed) Object.assign(x, { status: "failed", notSent: x.attempts, error: `${r.network}: ${found.failed}` });
        else {
          if (found.inbox) x.inInbox = true;
          if (found.postId) x.postId = found.postId;
          // The time we notice it. A reading brings the network's own time, and learning waits for one.
          if (x.status === "draft" && (found.live || found.postId)) Object.assign(x, { status: "published", publishedAt: this.now().toISOString() });
        }
        if (p.status !== "publishing") p.status = statusOf(p.results);
      });
    }
  }

  /**
   * Collects when the last collection is 6 hours old by the clock. On Autoscale the process sleeps and restarts,
   * so a count of timer ticks may never get there.
   */
  async collectMetricsIfDue(): Promise<boolean> {
    if (this.collecting) { await this.collecting; return false; }
    const last = Date.parse(this.load().metricsAttemptedAt ?? "");
    if (this.now().getTime() - last < METRICS_EVERY_MS) return false;
    const run = async () => {
      const state = this.load();
      state.metricsAttemptedAt = this.now().toISOString();
      this.opts.store.save(state);
      await this.collectMetrics();
    };
    try { await (this.collecting = run()); } finally { this.collecting = null; }
    return true;
  }

  /** Every reading (first 8 days) of what one agent published, by exact account and id. Never inferred from the time. */
  metricsHistory(createdBy: string, days = 14): SocialPostHistory[] {
    const since = new Date(this.now().getTime() - days * 86_400_000).toISOString();
    const { posts, metrics } = this.load();
    const byTarget = new Map<string, SocialMetricSnapshot[]>();
    for (const m of metrics) {
      if (!m.externalId || m.capturedAt < since) continue;
      const k = JSON.stringify([m.network, m.accountId, m.externalId]);
      byTarget.set(k, [...(byTarget.get(k) ?? []), m]);
    }
    return posts.filter((p) => p.createdBy === createdBy && p.publishAt >= since).slice(-500).flatMap((p) => p.results.flatMap((r) => {
      if (r.status !== "published" || !r.externalId) return [];
      const snapshots = (byTarget.get(JSON.stringify([r.network, r.accountId, r.externalId])) ?? []).sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
      const publishedAt = snapshots.find((m) => m.publishedAt)?.publishedAt ?? r.publishedAt ?? null;
      return [{ hubPostId: p.id, network: r.network, accountId: r.accountId, externalId: r.postId ?? r.externalId, publishedAt,
        snapshots: snapshots.filter((m) => !publishedAt || Date.parse(m.capturedAt) - Date.parse(publishedAt) <= 8 * 86_400_000) }];
    }));
  }

  /** Raw metric snapshots (newest per post) for agents that learn from results. */
  metricsSince(days = 30): SocialMetricSnapshot[] {
    const since = new Date(this.now().getTime() - days * 86_400_000).toISOString();
    const latest = new Map<string, SocialMetricSnapshot>();
    for (const m of this.load().metrics) {
      if (!m.externalId || m.capturedAt < since) continue;
      const k = `${m.network}:${m.externalId}`;
      const prev = latest.get(k);
      if (!prev || prev.capturedAt < m.capturedAt) latest.set(k, m);
    }
    return Array.from(latest.values());
  }

  analytics(days = 30) {
    const since = new Date(this.now().getTime() - days * 86_400_000).toISOString();
    return summarizeMetrics(this.load().metrics, since);
  }

  /** Picks the next slot (>= 15 min from now) at the historically best weekday/hour for these networks. */
  bestTime(networks: SocialNetwork[], metrics: SocialMetricSnapshot[] = this.load().metrics): Date {
    const now = this.now();
    const score = new Map<number, number>(); // key = weekday*24 + hour
    const relevant = metrics.filter((m) => networks.includes(m.network) && m.externalId);
    for (const m of relevant) {
      const d = new Date(m.capturedAt);
      const key = d.getDay() * 24 + d.getHours();
      score.set(key, (score.get(key) ?? 0) + engagementOf(m));
    }
    if (relevant.length < 10) {
      for (const n of networks) for (const h of DEFAULT_BEST_HOURS[n]) for (let wd = 0; wd < 7; wd++) {
        const key = wd * 24 + h;
        score.set(key, (score.get(key) ?? 0) + 1);
      }
    }
    let best: Date | null = null;
    let bestScore = -1;
    const start = new Date(now.getTime() + 15 * 60_000);
    for (let i = 0; i < 7 * 24; i++) {
      const slot = new Date(start);
      slot.setMinutes(0, 0, 0);
      slot.setHours(slot.getHours() + i + 1);
      const s = score.get(slot.getDay() * 24 + slot.getHours()) ?? 0;
      if (s > bestScore) { bestScore = s; best = slot; }
    }
    return best ?? start;
  }

  private expired(p: SocialPost): boolean {
    return p.expiresAt !== undefined && !(this.now().getTime() <= Date.parse(p.expiresAt));
  }

  /** Cancels waiting posts whose limit passed, so a pause or an outage never ends in a burst of old posts. */
  expireStale(): number {
    const state = this.load();
    const stale = state.posts.filter((p) => (p.status === "scheduled" || p.status === "pending_approval") && this.expired(p));
    for (const p of stale) {
      p.status = "cancelled";
      for (const r of p.results) if (r.status !== "published") r.error = "expired";
    }
    if (stale.length) this.opts.store.save(state);
    return stale.length;
  }

  /** Publishes everything that is due. Safe to call from a cron every minute. */
  async runDue(): Promise<SocialPost[]> {
    if (this.running) return [];
    this.running = true;
    try {
      await this.opts.store.refresh?.();
      await this.opts.credentials.refresh?.(); // accounts that cannot be read: nothing goes out on this visit
      // Left as "publishing" by a copy that died, or by an old queue saved over the outcome: the claim knows how it ended.
      if (this.opts.store.peek) for (const p of this.list({ status: "publishing" })) {
        const taken = await this.opts.store.peek(p.claim ?? claimOf(p)), current = this.get(p.id);
        if (current?.status !== "publishing" || current.claim !== p.claim) continue;
        if (taken !== null) this.adopt(p.id, taken);
        // Marked and not claimed: this version claims before it sends, so nothing was sent. It goes back to its place.
        else if (p.claim) this.mutate(p.id, (x) => { x.status = x.results.some((r) => r.status === "published" || r.status === "draft") ? statusOf(x.results) : "scheduled"; delete x.claim; });
        // No mark: an older version of the server, which sent without claiming, left it half way. It may be live.
        else this.mutate(p.id, leaveUnconfirmed);
      }
      this.expireStale();
      this.holdLate();
      const nowIso = this.now().toISOString();
      const due = this.list({ status: "scheduled" }).filter((p) => p.publishAt <= nowIso && (!p.held || p.recheck) && !this.kongWithoutYes(p));
      // Looking at KONG's agenda can take a while: the posts that need no look go first.
      const first = due.filter((p) => !this.ofKong(p));
      const done: SocialPost[] = [];
      // A held legacy post must not stop unrelated clips or consume attempts.
      for (const p of [...first, ...due.filter((x) => !first.includes(x))]) if (!mediaProblem(p.mediaUrls)) {
        // Earlier uploads in this batch can take minutes: check the limit again right before each one.
        if (this.expired(p)) this.expireStale();
        else try { done.push(await this.publishNow(p.id)); }
        // It waits with its reason, and the rest goes on. Another copy of the server took it in the meantime: the same.
        catch (e) { if (e instanceof SocialHubHeld) { if (this.get(p.id)?.status === "scheduled" && this.get(p.id)?.held !== e.message) this.mutate(p.id, (x) => { x.held = e.message; x.recheck = true; }); } else if (this.get(p.id)?.status === "scheduled") throw e; }
      }
      return done;
    } finally {
      this.running = false;
    }
  }

  /** Leaves very late posts for the owner to decide. */
  private holdLate() {
    const state = this.load(), limit = this.now().getTime() - LATE_MS;
    const late = state.posts.filter((p) => p.status === "scheduled" && (!p.held || p.recheck) && Date.parse(p.publishAt) < limit);
    for (const p of late) { p.held = HELD_LATE; delete p.recheck; }
    const unasked = state.posts.filter((p) => p.status === "scheduled" && (!p.held || p.recheck) && this.kongWithoutYes(p));
    for (const p of unasked) { p.held = HELD_KONG; delete p.recheck; }
    if (late.length || unasked.length) this.opts.store.save(state);
  }

  /** Also how the owner asks again for the networks that failed. What went out, or waits as a draft, is never sent again. */
  async publishNow(id: string): Promise<SocialPost> {
    if (!this.opts.publishingEnabled) throw new Error("Publicación externa apagada (SOCIAL_HUB_PUBLISHING_ENABLED≠true).");
    await this.opts.store.refresh?.();
    await this.opts.credentials.refresh?.();
    const askedPost = this.get(id);
    if (askedPost && this.opts.guard && ["scheduled", "partially_published"].includes(askedPost.status)) {
      // If it cannot be looked at, it does not go out.
      const why = await this.opts.guard(askedPost).catch(() => "No se pudo comprobar si todavía debe salir.");
      if (why) throw new SocialHubHeld(why);
    }
    let before: SocialPostStatus = "scheduled";
    const post = this.mutate(id, (p) => {
      before = p.status;
      if (p.status === "draft_sent" && !canRetry(p)) throw new Error("El borrador ya está en la bandeja de TikTok. Publícalo allí.");
      if (p.status === "partially_published" && !canRetry(p)) throw new Error("No queda nada que volver a enviar. Lo que está sin confirmar puede estar publicado: míralo en la red; si no salió, crea un post nuevo.");
      if (!["scheduled", "partially_published", "draft_sent"].includes(p.status)) throw new Error(`Post en estado ${p.status}`);
      if (this.expired(p)) throw new Error("El post venció (expiresAt) y no se publica tarde.");
      const issue = mediaProblem(p.mediaUrls);
      if (issue) throw new SocialHubValidationError([issue]);
      p.status = "publishing";
      p.claim = claimOf(p);
      p.startedAt = this.now().toISOString();
      delete p.held;
      delete p.recheck;
    });
    // `running` only protects one process. The claim is a row of its own, so an old copy of the queue saved by
    // another server cannot undo it: whatever that copy says, this publication starts once.
    const claim = post.claim!, at = this.now().toISOString();
    let taken: string | null;
    try { taken = await this.opts.store.claim?.(claim, JSON.stringify({ at })) ?? null; }
    catch (e) { this.mutate(id, (p) => { if (p.status === "publishing") { p.status = before; delete p.claim; } }); throw e; }
    if (taken !== null) return this.adopt(id, taken);
    // Saving the claim may have brought in a cancellation from another copy: nothing was sent yet, so it wins.
    if (this.get(id)?.status === "cancelled") return this.get(id)!;
    const maxAttempts = this.opts.maxAttempts ?? 3;
    const asked = new Set<SocialPost["results"][number]>();
    for (const target of post.targets) {
      const result = post.results.find((r) => r.network === target.network && r.accountId === target.accountId)!;
      if (result.status === "published" || result.status === "draft" || result.unconfirmed) continue;
      asked.add(result);
      let cred: SocialAccountCredential | null;
      // A renewal that fails sent nothing, and must not lose what the other networks answered.
      // The network before this one can take minutes: the account may have been removed meanwhile.
      try { if (asked.size > 1) await this.opts.credentials.refresh?.(); cred = await this.opts.credentials.get(target.network, target.accountId); }
      catch { result.status = "failed"; result.error = "no se pudo comprobar o renovar el permiso de la cuenta"; continue; }
      if (!cred) { result.status = "failed"; result.error = "cuenta no conectada"; continue; }
      if (target.network === "youtube" && this.youtubeUploadsOnDay(target.accountId, post) >= YOUTUBE_DAILY_UPLOAD_CAP) {
        result.status = "failed";
        result.error = `youtube: dailyCapReached: ya hay ${YOUTUBE_DAILY_UPLOAD_CAP} Shorts hoy en este canal (límite para no agotar la cuota de la API)`;
        continue;
      }
      if (target.options?.delivery === "inbox" && this.pendingDrafts(target.accountId) >= TIKTOK_PENDING_DRAFTS) {
        result.status = "failed";
        result.error = `tiktok: ya hay ${TIKTOK_PENDING_DRAFTS} borradores sin publicar en esta cuenta en 24 horas (límite de TikTok)`;
        continue;
      }
      for (let i = 0; i < maxAttempts; i++) { // in each try: one that used them all can be asked for again
        result.attempts++;
        result.triedAt = this.now().toISOString();
        try {
          const out = await this.providers[target.network].publish(post, target, cred, this.fetchImpl);
          Object.assign(result, { status: out.draft ? "draft" : "published", externalId: out.externalId, url: out.url, publishedAt: this.now().toISOString(), error: undefined });
          break;
        } catch (err) {
          result.status = "failed";
          result.error = err instanceof Error ? err.message : String(err);
          // An error that does not say in which step it happened proves nothing either.
          if (!(err instanceof SocialPublishError) || err.unconfirmed) { result.unconfirmed = true; result.error = `${UNCONFIRMED} (${result.error})`.slice(0, 300); break; }
          result.notSent = result.attempts;
          if (!err.retryable) break;
        }
      }
    }
    // Only what was asked now: the draft of another network may have been published meanwhile.
    const saved = this.mutate(id, (p) => { p.results = p.results.map((r) => post.results.find((x) => x.network === r.network && x.accountId === r.accountId && asked.has(x)) ?? r); p.status = statusOf(p.results); p.tries = (post.tries ?? 0) + 1; delete p.claim; });
    // If this is not saved, nobody publishes it again either: it ends as unconfirmed (see adopt).
    await this.opts.store.settle?.(claim, JSON.stringify({ at, status: saved.status, results: saved.results, tries: saved.tries })).catch(() => undefined);
    return saved;
  }

  /** Another copy of the server took this publication: keep its outcome, wait for it, or say that it is not known. */
  private adopt(id: string, taken: string): SocialPost {
    let row: { at?: string; status?: SocialPostStatus; results?: SocialPost["results"]; tries?: number } = {};
    try { row = JSON.parse(taken); } catch { /* unreadable counts as unknown */ }
    return this.mutate(id, (p) => {
      if (row.status && Array.isArray(row.results)) { p.status = row.status; p.results = row.results; p.tries = row.tries; delete p.claim; return; }
      if (p.status !== "publishing") return; // cancelled in another copy meanwhile
      if (this.now().getTime() - Date.parse(row.at ?? "") < CLAIM_WAIT_MS) return; // stays as publishing: it is, in the other copy
      leaveUnconfirmed(p);
    });
  }

  /** Drafts of one account in the last 24 hours that nobody published yet. One without an answer counts: it may be there. */
  pendingDrafts(accountId: string): number {
    const since = this.now().getTime() - 86_400_000;
    return this.load().posts.filter((p) => p.targets.some((t) => t.network === "tiktok" && t.accountId === accountId && t.options?.delivery === "inbox")
      && p.results.some((r) => r.network === "tiktok" && r.accountId === accountId && (r.status === "draft" || r.unconfirmed) && Date.parse(r.publishedAt ?? r.triedAt ?? p.publishAt) > since)).length;
  }

  /**
   * YouTube uploads that use this account's day (Pacific time, where the API quota resets at midnight): the ones that went out
   * today, whatever day they were planned for, and the ones planned for the same day as this post. One without an answer
   * counts, and so does one that started before this post and is still going out.
   */
  youtubeUploadsOnDay(accountId: string, post: Pick<SocialPost, "id" | "publishAt" | "startedAt">): number {
    const day = (at: string | Date) => new Date(at).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
    const today = day(this.now()), planned = day(post.publishAt), turn = (p: Pick<SocialPost, "id" | "startedAt">) => `${p.startedAt ?? ""}:${p.id}`;
    return this.load().posts.filter((p) => p.id !== post.id && p.results.some((r) => r.network === "youtube" && r.accountId === accountId && (
      r.status === "published" || r.unconfirmed ? day(r.publishedAt ?? r.triedAt ?? p.publishAt) === today || day(p.publishAt) === planned
        : p.status === "publishing" && turn(p) < turn(post)))).length;
  }

  private mutate(id: string, fn: (p: SocialPost) => void): SocialPost {
    const state = this.load();
    const p = state.posts.find((x) => x.id === id);
    if (!p) throw new Error("Post no encontrado");
    fn(p);
    this.opts.store.save(state);
    return structuredClone(p);
  }
}

/** It must not go out now. The message is the reason, for the owner. */
export class SocialHubHeld extends Error {}

export class SocialHubValidationError extends Error {
  problems: string[];
  constructor(problems: string[]) {
    super(problems.join(" "));
    this.problems = problems;
  }
}
