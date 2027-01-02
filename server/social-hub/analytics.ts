// Per-post analytics collectors for every Social Hub network (official read APIs only).
import type { SocialMetricSnapshot, SocialNetwork, SocialPost } from "@shared/social-hub";
import { engagementOf } from "@shared/social-hub";
import { META_GRAPH as GRAPH } from "./meta";
import type { FetchLike, SocialAccountCredential } from "./providers";

type Metrics = Omit<SocialMetricSnapshot, "network" | "accountId" | "externalId" | "capturedAt">;
type Collector = (externalId: string, cred: SocialAccountCredential, f: FetchLike) => Promise<Metrics>;

const THREADS = "https://graph.threads.net/v1.0";

async function getJson(f: FetchLike, url: string, init: RequestInit = {}): Promise<any> {
  const res = await f(url, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Views of a Reel on one of our pages. `blue_reels_play_count` counts plays without repeats. Meta's own pages do not agree on
 * the permission (read_insights with pages_read_engagement, or with pages_manage_engagement), so a refusal is an error, never a zero.
 */
async function reelMetrics(id: string, c: SocialAccountCredential, f: FetchLike): Promise<Metrics> {
  if (!/^\d+$/.test(id)) throw new Error("facebook: el reel todavía no está confirmado");
  // Meta looks at the music after it publishes. What it found is told also when the numbers cannot be read.
  let musicNotice: string | undefined; try { const check = (await getJson(f, `${GRAPH}/${id}?fields=copyright_check_information&access_token=${encodeURIComponent(c.accessToken)}`))?.copyright_check_information; if (check?.status?.matches_found === true) musicNotice = JSON.stringify(check.copyright_matches ?? "").includes('"BLOCK"') ? "Facebook bloqueó o silenció el video en algún país por la música" : "Facebook reconoció la música y avisó de que tiene dueño"; } catch { /* without that permission nobody knows */ }
  try { return { ...await reelNumbers(id, c, f), ...(musicNotice ? { musicNotice } : {}) }; } catch (error) { if (musicNotice) return { musicNotice }; throw error; }
}
async function reelNumbers(id: string, c: SocialAccountCredential, f: FetchLike): Promise<Metrics> {
  const body = await getJson(f, `${GRAPH}/${id}/video_insights?metric=blue_reels_play_count,post_video_likes_by_reaction_type,post_video_social_actions&access_token=${encodeURIComponent(c.accessToken)}`);
  const of = (name: string) => (body?.data ?? []).find((d: any) => d.name === name)?.values?.[0]?.value;
  const views = of("blue_reels_play_count"), likes = of("post_video_likes_by_reaction_type"), actions = of("post_video_social_actions");
  if (!Number.isSafeInteger(views)) throw new Error("facebook: sin vistas para este reel");
  const sum = (v: any) => v && typeof v === "object" ? Object.values(v).reduce((n: number, x) => n + (Number(x) || 0), 0) : undefined;
  const watchSeconds = await watched(f, `${GRAPH}/${id}/video_insights?metric=post_video_avg_time_watched&access_token=${encodeURIComponent(c.accessToken)}`, "post_video_avg_time_watched");
  return { views, likes: sum(likes), comments: actions?.COMMENT, shares: actions?.SHARE, ...watchSeconds };
}
/** Asked for apart: where it is not given (a photo, a permission that is lacking) the other numbers are still read. Meta says it in milliseconds. */
async function watched(f: FetchLike, url: string, name: string): Promise<Pick<Metrics, "watchSeconds">> {
  try { const row = ((await getJson(f, url)).data ?? []).find((d: any) => d.name === name), value = row?.values?.[0]?.value ?? row?.total_value?.value; return typeof value === "number" && value > 0 ? { watchSeconds: value / 1000 } : {}; } catch { return {}; }
}
/** One of the account's own posts by the code in its link: Instagram only reads a post by its number. */
export async function instagramPostByCode(code: string, c: SocialAccountCredential, f: FetchLike): Promise<{ id: string; publishedAt?: string } | null> {
  let after = "";
  for (let page = 0; page < 4; page++) {
    const body = await getJson(f, `${GRAPH}/${encodeURIComponent(c.accountId)}/media?fields=id,permalink,timestamp&limit=50${after && `&after=${encodeURIComponent(after)}`}&access_token=${encodeURIComponent(c.accessToken)}`);
    const found = (body?.data ?? []).find((row: any) => String(row?.permalink ?? "").split("/").includes(code)), at = Date.parse(found?.timestamp ?? "");
    if (found?.id) return { id: String(found.id), ...(at > 0 ? { publishedAt: new Date(at).toISOString() } : {}) };
    after = body?.paging?.next ? String(body?.paging?.cursors?.after ?? "") : ""; if (!after) return null;
  }
  return null;
}

const insightsToMap = (data: any[] = []): Record<string, number> =>
  Object.fromEntries(data.map((d) => [d.name, Number(d.values?.[0]?.value ?? d.total_value?.value ?? 0)]));

export const COLLECTORS: Record<SocialNetwork, Collector> = {
  async facebook(id, c, f) {
    if (id.startsWith("reel:")) return reelMetrics(id.slice(5), c, f);
    const t = encodeURIComponent(c.accessToken);
    const base = await getJson(f, `${GRAPH}/${id}?fields=shares,reactions.summary(true).limit(0),comments.summary(true).limit(0)&access_token=${t}`);
    // Meta took away post_impressions and post_impressions_unique; these two are the replacements it names.
    let ins: Record<string, number> = {};
    try { ins = insightsToMap((await getJson(f, `${GRAPH}/${id}/insights?metric=post_media_view,post_total_media_view_unique,post_clicks&access_token=${t}`)).data); } catch { /* insights need page perms */ }
    return { likes: base.reactions?.summary?.total_count, comments: base.comments?.summary?.total_count, shares: base.shares?.count ?? 0, impressions: ins.post_media_view, reach: ins.post_total_media_view_unique, clicks: ins.post_clicks };
  },
  async instagram(id, c, f) {
    const m = insightsToMap((await getJson(f, `${GRAPH}/${id}/insights?metric=reach,views,likes,comments,shares,saved&access_token=${encodeURIComponent(c.accessToken)}`)).data);
    const watchSeconds = await watched(f, `${GRAPH}/${id}/insights?metric=ig_reels_avg_watch_time&access_token=${encodeURIComponent(c.accessToken)}`, "ig_reels_avg_watch_time");
    return { reach: m.reach, views: m.views, likes: m.likes, comments: m.comments, shares: m.shares, saves: m.saved, ...watchSeconds };
  },
  async threads(id, c, f) {
    const m = insightsToMap((await getJson(f, `${THREADS}/${id}/insights?metric=views,likes,replies,reposts,quotes&access_token=${encodeURIComponent(c.accessToken)}`)).data);
    return { views: m.views, likes: m.likes, comments: m.replies, shares: (m.reposts ?? 0) + (m.quotes ?? 0) };
  },
  async tiktok(id, c, f) {
    // TikTok returns publish_id on post; the video id arrives via status/fetch. Accept either "video:<id>" or a raw video id.
    const videoId = tiktokVideoId(id);
    if (!videoId) throw new Error("tiktok: todavía no hay id público del video");
    const body = await getJson(f, "https://open.tiktokapis.com/v2/video/query/?fields=id,create_time,view_count,like_count,comment_count,share_count", {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${c.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ filters: { video_ids: [videoId] } }),
    });
    // An empty answer is not a zero: a reading without real numbers is never stored.
    const v = (body?.data?.videos ?? []).find((x: any) => String(x?.id) === videoId);
    if (!v || !Number.isSafeInteger(v.view_count)) throw new Error("tiktok: sin métricas para este video");
    const at = Number(v.create_time) * 1000;
    return { ...(at > 0 ? { publishedAt: new Date(at).toISOString() } : {}), views: v.view_count, likes: v.like_count, comments: v.comment_count, shares: v.share_count };
  },
  async youtube(id, c, f) {
    const body = await getJson(f, `https://www.googleapis.com/youtube/v3/videos?part=statistics,status,contentDetails&id=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${c.accessToken}` } });
    const video = body.items?.[0], refused = ["claim", "copyright"].includes(video?.status?.rejectionReason), countries = video?.contentDetails?.regionRestriction, musicNotice = refused ? "YouTube rechazó el video por los derechos de la música" : countries?.blocked?.length || countries?.allowed ? "YouTube bloqueó el video en algunos países, casi siempre por la música" : undefined, s = video?.statistics ?? (musicNotice ? {} : undefined), n = (v: unknown) => v === undefined ? undefined : Number(v);
    if (!s) throw new Error("youtube: sin métricas para este video"); // removed or hidden: that is not a zero
    return { views: n(s.viewCount), likes: n(s.likeCount), comments: n(s.commentCount), ...(musicNotice ? { musicNotice } : {}) };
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

/** TikTok video id from a stored id, or null while only the publish_id is known. */
export const tiktokVideoId = (id: string): string | null => /^(?:video:)?(\d{8,25})$/.exec(id)?.[1] ?? null;

/** What a network says about something it accepted. `live`: it is published. `inbox`: it waits for the owner. */
export interface PostState { postId?: string; failed?: string; live?: boolean; inbox?: boolean }

/** A Reel is accepted first and published after Meta processes it. */
export async function resolveFacebookReel(id: string, cred: SocialAccountCredential, f: FetchLike): Promise<PostState> {
  if (!id.startsWith("reel:")) return {};
  const { status: s = {} } = await getJson(f, `${GRAPH}/${id.slice(5)}?fields=status&access_token=${encodeURIComponent(cred.accessToken)}`, { signal: AbortSignal.timeout(30_000) });
  if (s.video_status === "error" || [s.uploading_phase, s.processing_phase, s.publishing_phase].some((p: any) => p?.status === "error")) return { failed: "reel_processing_failed" };
  return s.publishing_phase?.status === "complete" && !["draft", "scheduled"].includes(String(s.publishing_phase.publish_status).toLowerCase()) ? { postId: id, live: true } : {};
}

/**
 * TikTok answers a publication with a publish_id. Its status endpoint gives the public video id once the video is
 * live, or the reason it was refused. Ids are int64, beyond JavaScript's safe integers: they are read as text.
 */
export async function resolveTiktokPost(publishId: string, cred: SocialAccountCredential, f: FetchLike): Promise<PostState> {
  const res = await f("https://open.tiktokapis.com/v2/post/publish/status/fetch/", {
    method: "POST",
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${cred.accessToken}`, "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify({ publish_id: publishId }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = JSON.parse((await res.text()).replace(/([[,:]\s*)(\d{16,})(?=\s*[,\]}])/g, '$1"$2"'))?.data ?? {};
  if (data.status === "FAILED") return { failed: String(data.fail_reason ?? "unknown").replace(/[^a-z0-9_]/gi, "_").slice(0, 60) };
  const ids = (Array.isArray(data.publicaly_available_post_id) ? data.publicaly_available_post_id : []).map(String).filter(tiktokVideoId);
  // SEND_TO_USER_INBOX is a draft that the owner has not published. The public id comes later, once anybody can see it.
  return { ...(data.status === "PUBLISH_COMPLETE" || ids.length ? { live: true } : {}), ...(data.status === "SEND_TO_USER_INBOX" ? { inbox: true } : {}), ...(ids.length === 1 ? { postId: ids[0] } : {}) };
}

/** Collects fresh snapshots for every published target of the given posts. Errors are skipped, not thrown. */
export async function collectPostMetrics(
  posts: SocialPost[],
  getCred: (n: SocialNetwork, accountId: string) => Promise<SocialAccountCredential | null>,
  f: FetchLike,
  now: Date,
  collectors: Partial<Record<SocialNetwork, Collector>> = COLLECTORS,
): Promise<{ snapshots: SocialMetricSnapshot[]; errors: string[] }> {
  const snapshots: SocialMetricSnapshot[] = [];
  const errors: string[] = [];
  for (const post of posts) for (const r of post.results) {
    if (r.status !== "published" || !r.externalId) continue;
    const collect = collectors[r.network];
    const cred = await getCred(r.network, r.accountId);
    if (!collect || !cred) continue;
    try {
      const m = await collect(r.postId ?? r.externalId, cred, f);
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
