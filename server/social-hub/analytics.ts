// Per-post analytics collectors for every Social Hub network (official read APIs only).
import type { SocialMetricSnapshot, SocialNetwork, SocialPost } from "@shared/social-hub";
import { engagementOf } from "@shared/social-hub";
import type { FetchLike, SocialAccountCredential } from "./providers";

type Metrics = Omit<SocialMetricSnapshot, "network" | "accountId" | "externalId" | "capturedAt">;
type Collector = (externalId: string, cred: SocialAccountCredential, f: FetchLike) => Promise<Metrics>;

const GRAPH = "https://graph.facebook.com/v21.0";
const THREADS = "https://graph.threads.net/v1.0";

async function getJson(f: FetchLike, url: string, init: RequestInit = {}): Promise<any> {
  const res = await f(url, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const insightsToMap = (data: any[] = []): Record<string, number> =>
  Object.fromEntries(data.map((d) => [d.name, Number(d.values?.[0]?.value ?? d.total_value?.value ?? 0)]));

export const COLLECTORS: Record<SocialNetwork, Collector> = {
  async facebook(id, c, f) {
    const t = encodeURIComponent(c.accessToken);
    const base = await getJson(f, `${GRAPH}/${id}?fields=shares,reactions.summary(true).limit(0),comments.summary(true).limit(0)&access_token=${t}`);
    let ins: Record<string, number> = {};
    try { ins = insightsToMap((await getJson(f, `${GRAPH}/${id}/insights?metric=post_impressions,post_impressions_unique,post_clicks&access_token=${t}`)).data); } catch { /* insights need page perms */ }
    return { likes: base.reactions?.summary?.total_count, comments: base.comments?.summary?.total_count, shares: base.shares?.count ?? 0, impressions: ins.post_impressions, reach: ins.post_impressions_unique, clicks: ins.post_clicks };
  },
  async instagram(id, c, f) {
    const m = insightsToMap((await getJson(f, `${GRAPH}/${id}/insights?metric=reach,views,likes,comments,shares,saved&access_token=${encodeURIComponent(c.accessToken)}`)).data);
    return { reach: m.reach, views: m.views, likes: m.likes, comments: m.comments, shares: m.shares, saves: m.saved };
  },
  async threads(id, c, f) {
    const m = insightsToMap((await getJson(f, `${THREADS}/${id}/insights?metric=views,likes,replies,reposts,quotes&access_token=${encodeURIComponent(c.accessToken)}`)).data);
    return { views: m.views, likes: m.likes, comments: m.replies, shares: (m.reposts ?? 0) + (m.quotes ?? 0) };
  },
  async tiktok(id, c, f) {
    const headers = { Authorization: `Bearer ${c.accessToken}`, "Content-Type": "application/json" };
    let videoId = id.replace(/^video:/, "");
    if (!/^\d+$/.test(videoId)) {
      const res = await f("https://open.tiktokapis.com/v2/post/publish/status/fetch/", {
        method: "POST", headers, body: JSON.stringify({ publish_id: id }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // TikTok returns int64 IDs. Quote numeric array entries before JS rounds them.
      const raw = await res.text();
      const status = JSON.parse(raw.replace(/("publicaly_available_post_id"\s*:\s*\[)([\d,\s]+)\]/g,
        (_, prefix, ids) => prefix + ids.replace(/\d+/g, '"$&"') + "]"));
      const ids = status.data?.publicaly_available_post_id;
      if (status.error?.code !== "ok" || status.data?.status !== "PUBLISH_COMPLETE" ||
          !Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== "string" || !/^\d+$/.test(ids[0])) {
        throw new Error("TikTok: no single confirmed public video");
      }
      videoId = ids[0];
    }
    const body = await getJson(f, "https://open.tiktokapis.com/v2/video/query/?fields=id,create_time,view_count,like_count,comment_count,share_count", {
      method: "POST", headers, body: JSON.stringify({ filters: { video_ids: [videoId] } }),
    });
    const v = body?.data?.videos?.find((row: any) => row.id === videoId);
    if (body?.error?.code !== "ok" || !v || !Number.isSafeInteger(v.view_count) || v.view_count < 0) {
      throw new Error("TikTok: no matching video metrics");
    }
    return { videoId, videoCreatedAt: Number.isSafeInteger(v.create_time) && v.create_time > 0
      ? new Date(v.create_time * 1000).toISOString() : undefined,
      views: v.view_count, likes: v.like_count, comments: v.comment_count, shares: v.share_count };
  },
  async youtube(id, c, f) {
    const body = await getJson(f, `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${c.accessToken}` } });
    const s = body.items?.[0]?.statistics ?? {};
    return { views: Number(s.viewCount ?? 0), likes: Number(s.likeCount ?? 0), comments: Number(s.commentCount ?? 0) };
  },
  async x(id, c, f) {
    const body = await getJson(f, `https://api.x.com/2/tweets/${encodeURIComponent(id)}?tweet.fields=public_metrics`, { headers: { Authorization: `Bearer ${c.accessToken}` } });
    const m = body.data?.public_metrics ?? {};
    return { impressions: m.impression_count, likes: m.like_count, comments: m.reply_count, shares: (m.retweet_count ?? 0) + (m.quote_count ?? 0), saves: m.bookmark_count };
  },
  async linkedin(id, c, f) {
    const body = await getJson(f, `https://api.linkedin.com/rest/socialActions/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${c.accessToken}`, "LinkedIn-Version": "202410", "X-Restli-Protocol-Version": "2.0.0" } });
    return { likes: body.likesSummary?.totalLikes, comments: body.commentsSummary?.aggregatedTotalComments };
  },
  async reddit(id, c, f) {
    const body = await getJson(f, `https://oauth.reddit.com/api/info?id=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${c.accessToken}`, "User-Agent": "blackops-social-hub/1.0" } });
    const d = body.data?.children?.[0]?.data ?? {};
    return { likes: d.score, comments: d.num_comments };
  },
};

/** Collects fresh snapshots for every published target of the given posts. Errors are skipped, not thrown. */
export async function collectPostMetrics(
  posts: SocialPost[],
  getCred: (n: SocialNetwork, accountId: string) => Promise<SocialAccountCredential | null>,
  f: FetchLike,
  now: Date,
  collectors: Partial<Record<SocialNetwork, Collector>> = COLLECTORS,
  history: SocialMetricSnapshot[] = [],
): Promise<{ snapshots: SocialMetricSnapshot[]; errors: string[] }> {
  const snapshots: SocialMetricSnapshot[] = [];
  const errors: string[] = [];
  const resolved = new Map<string, string>();
  for (const m of history) {
    if (m.network === "tiktok" && m.externalId && m.videoId && /^\d+$/.test(m.videoId))
      resolved.set(JSON.stringify([m.accountId, m.externalId]), m.videoId);
  }
  for (const post of posts) for (const r of post.results) {
    if (r.status !== "published" || !r.externalId) continue;
    const collect = collectors[r.network];
    const cred = await getCred(r.network, r.accountId);
    if (!collect || !cred) continue;
    try {
      const known = r.network === "tiktok" && resolved.get(JSON.stringify([r.accountId, r.externalId]));
      const m = await collect(known || r.externalId, cred, f);
      snapshots.push({ network: r.network, accountId: r.accountId, externalId: r.externalId, capturedAt: now.toISOString(), ...m });
    } catch (e) {
      errors.push(`${r.network}/${r.externalId}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return { snapshots, errors };
}

export interface SocialAnalyticsSummary {
  byNetwork: Record<string, { posts: number; views: number; likes: number; comments: number; shares: number; engagement: number }>;
  topPosts: Array<{ network: SocialNetwork; externalId: string; engagement: number; views: number }>;
}

/** Latest snapshot per post, aggregated per network, plus top 10 posts. */
export function summarizeMetrics(metrics: SocialMetricSnapshot[], sinceIso?: string): SocialAnalyticsSummary {
  const latest = new Map<string, SocialMetricSnapshot>();
  for (const m of metrics) {
    if (!m.externalId || (sinceIso && m.capturedAt < sinceIso)) continue;
    const k = `${m.network}:${m.externalId}`;
    const prev = latest.get(k);
    if (!prev || prev.capturedAt < m.capturedAt) latest.set(k, m);
  }
  const byNetwork: SocialAnalyticsSummary["byNetwork"] = {};
  const top: SocialAnalyticsSummary["topPosts"] = [];
  for (const m of Array.from(latest.values())) {
    const n = (byNetwork[m.network] ||= { posts: 0, views: 0, likes: 0, comments: 0, shares: 0, engagement: 0 });
    const e = engagementOf(m);
    n.posts++; n.views += m.views ?? m.impressions ?? 0; n.likes += m.likes ?? 0; n.comments += m.comments ?? 0; n.shares += m.shares ?? 0; n.engagement += e;
    top.push({ network: m.network, externalId: m.externalId!, engagement: e, views: m.views ?? m.impressions ?? 0 });
  }
  top.sort((a, b) => b.engagement - a.engagement);
  return { byNetwork, topPosts: top.slice(0, 10) };
}

/** First observed sample within six hours after each milestone, per account and public video. */
export function tiktokFeedback(metrics: SocialMetricSnapshot[], since: string, now: Date) {
  const samples = new Map<string, SocialMetricSnapshot & { hours: number }>();
  for (const m of metrics) {
    if (m.network !== "tiktok" || !m.videoId || !m.videoCreatedAt || m.views == null ||
        m.capturedAt < since || Date.parse(m.capturedAt) > now.getTime()) continue;
    const age = (Date.parse(m.capturedAt) - Date.parse(m.videoCreatedAt)) / 3600000;
    const hours = [24, 72].find(h => age >= h && age < h + 6);
    if (!hours) continue;
    const key = JSON.stringify([m.accountId, m.videoId, hours]);
    const prev = samples.get(key);
    if (!prev || prev.capturedAt > m.capturedAt) samples.set(key, { ...m, hours });
  }
  const rows = [...samples.values()];
  return rows.map(m => {
    const prior = rows.filter(p => p.accountId === m.accountId && p.hours === m.hours &&
      p.videoCreatedAt! < m.videoCreatedAt! && p.capturedAt <= m.capturedAt)
      .map(p => p.views!).sort((a, b) => a - b);
    const n = prior.length;
    const median = n >= 5 ? (prior[Math.floor((n - 1) / 2)] + prior[Math.floor(n / 2)]) / 2 : null;
    return { ...m, baselineCount: n, medianViews: median, viewsAboveMedian: median === null ? null : m.views! - median };
  });
}

/** Only for explicit "best" requests on the two Clippers brands. */
export function clippersSlot(metrics: SocialMetricSnapshot[], posts: SocialPost[], account: string, now: Date) {
  const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit" });
  const since = new Date(now.getTime() - 90 * 86400000).toISOString();
  const groups = new Map<number, number[]>([[9, []], [17, []]]);
  for (const m of tiktokFeedback(metrics.filter(m => m.accountId === account), since, now)) {
    if (m.hours === 24) groups.get(Number(clock.format(new Date(m.videoCreatedAt!))))?.push(m.views!);
  }
  const median = (values: number[]) => {
    values.sort((a, b) => a - b);
    return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
  };
  const morning = groups.get(9)!, evening = groups.get(17)!;
  const preferred = Math.min(morning.length, evening.length) >= 5 && median(morning) !== median(evening)
    ? median(morning) > median(evening) ? 9 : 17 : null;
  const busy = posts.filter(p => p.status !== "cancelled" && p.targets.some(t =>
    t.network === "tiktok" && t.accountId === account)).map(p => Date.parse(p.publishAt));
  const first = Math.ceil((now.getTime() + 900000) / 3600000) * 3600000;
  let fallback: Date | null = null;
  for (let i = 0; i < 24 * 90; i++) {
    const slot = new Date(first + i * 3600000);
    const hour = Number(clock.format(slot));
    if (!groups.has(hour) || busy.some(t => Math.abs(t - slot.getTime()) < 3600000)) continue;
    if (fallback && slot.getTime() - fallback.getTime() >= 86400000) return fallback;
    if (!preferred || hour === preferred) return slot;
    fallback ??= slot;
  }
  if (!fallback) throw new Error("Clippers: no free TikTok slot");
  return fallback;
}
