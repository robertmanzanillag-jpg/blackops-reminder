// Official-API publishers for every network the Social Hub supports.
// Each provider only talks to the network's own API with the account's OAuth token.
import type { SocialMetricSnapshot, SocialNetwork, SocialPost, SocialPostTarget } from "@shared/social-hub";
import { KONG_TEAM } from "@shared/social-hub";
import { META_GRAPH as GRAPH, META_UPLOAD } from "./meta";
import { COLLECTORS, resolveFacebookReel, resolveTiktokPost, type PostState } from "./analytics";
import { METRICOOL_IMPORTED_ACCOUNTS } from "@shared/social-hub-accounts";

export type FetchLike = typeof fetch;

export interface SocialAccountCredential {
  network: SocialNetwork;
  accountId: string; // page id, IG user id, channel id, org urn, reddit username…
  accessToken: string;
}

/** Codex task: replace env store with DB-backed OAuth store with refresh. */
export interface SocialCredentialStore {
  /** Reads the accounts again, as another copy of the server may have left them. It fails if they cannot be read. */
  refresh?(): Promise<void>;
  get(network: SocialNetwork, accountId: string): Promise<SocialAccountCredential | null>;
}

export interface PublishOutcome {
  externalId: string;
  url?: string;
  /** Sent to the owner's inbox: not published. */
  draft?: boolean;
}

export interface SocialProvider {
  network: SocialNetwork;
  publish(post: SocialPost, target: SocialPostTarget, cred: SocialAccountCredential, fetchImpl: FetchLike): Promise<PublishOutcome>;
  /** Turns the job id of `publish` into the public id, or says why it was refused. Only for networks that answer with one. */
  resolvePost?(externalId: string, cred: SocialAccountCredential, fetchImpl: FetchLike): Promise<PostState>;
  /** Reads the numbers of one post. Without it the network's own reader is used. */
  metrics?(postId: string, cred: SocialAccountCredential, fetchImpl: FetchLike): Promise<Omit<SocialMetricSnapshot, "network" | "accountId" | "externalId" | "capturedAt">>;
}

export class SocialPublishError extends Error {
  network: SocialNetwork;
  retryable: boolean;
  /** The step that makes it public was sent and its answer is lost or says nothing: it may be live. */
  unconfirmed: boolean;
  constructor(network: SocialNetwork, message: string, retryable = true, unconfirmed = false) {
    super(`${network}: ${message}`);
    this.network = network;
    this.retryable = retryable && !unconfirmed;
    this.unconfirmed = unconfirmed;
  }
}

const THREADS = "https://graph.threads.net/v1.0";

/** Errors that happen before any connection exists: the only proof, without asking the network, that nothing was sent. */
const NEVER_LEFT = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]);

/**
 * One request. `last` marks the step that makes the post public: there, no answer, a 5xx or a 408 prove nothing, so it
 * ends as unconfirmed. In the steps before it (containers, uploads, checks) nothing is public yet and it may be tried again.
 */
async function sent<T>(network: SocialNetwork, last: boolean, work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (e: any) {
    if (e instanceof SocialPublishError) throw e;
    const refused = /^(METRICOOL_DISABLED|SOCIAL_HUB_)/.test(String(e?.message)); // our own guard, before sending
    throw new SocialPublishError(network, String(e?.message ?? e).slice(0, 200), !refused, last && !refused && !NEVER_LEFT.has(e?.cause?.code ?? e?.code));
  }
}
const silent = (status: number) => status >= 500 || status === 408;

async function call(network: SocialNetwork, fetchImpl: FetchLike, url: string, init: RequestInit, last = false): Promise<any> {
  const { res, text } = await sent(network, last, async () => { const res = await fetchImpl(url, init); return { res, text: await res.text() }; });
  let body: any = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  if (!res.ok) {
    const retryable = res.status === 429 || res.status >= 500;
    const msg = body?.error?.message ?? body?.message ?? body?.detail ?? `HTTP ${res.status}`;
    throw new SocialPublishError(network, String(msg).slice(0, 300), retryable, last && silent(res.status));
  }
  return body;
}

function form(params: Record<string, string>): URLSearchParams {
  return new URLSearchParams(params);
}

function captionFor(post: SocialPost, target: SocialPostTarget): string {
  return target.caption ?? post.caption;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function pollUntil(check: () => Promise<boolean>, tries = 30, everyMs = 4000) {
  for (let i = 0; i < tries; i++) {
    if (await check()) return;
    await wait(everyMs);
  }
  throw new SocialPublishError("instagram", "el contenedor de media no terminó de procesar");
}

/** Vertical video as a Reel: session, Meta takes the file from our address, and the last step makes it public. */
async function facebookReel(message: string, post: SocialPost, base: string, token: string, f: FetchLike): Promise<PublishOutcome> {
  const start = await call("facebook", f, `${base}/video_reels`, { method: "POST", body: form({ upload_phase: "start", access_token: token }) });
  if (!/^\d+$/.test(String(start?.video_id ?? ""))) throw new SocialPublishError("facebook", "Meta no abrió la subida del reel");
  const id = String(start.video_id);
  const moved = await call("facebook", f, `${META_UPLOAD}/${id}`, { method: "POST", headers: { Authorization: `OAuth ${token}`, file_url: post.mediaUrls[0] } });
  if (moved?.success !== true) throw new SocialPublishError("facebook", "Meta no pudo leer el archivo del reel");
  const done = await call("facebook", f, `${base}/video_reels`, { method: "POST", body: form({ upload_phase: "finish", video_id: id, video_state: "PUBLISHED", description: message, access_token: token }) }, true);
  if (done?.success !== true) throw new SocialPublishError("facebook", "Meta no confirmó el reel", false, true);
  return { externalId: `reel:${id}`, url: `https://www.facebook.com/reel/${id}` };
}

export const facebookProvider: SocialProvider = {
  network: "facebook",
  resolvePost: resolveFacebookReel,
  async publish(post, target, cred, f) {
    const message = captionFor(post, target);
    const base = `${GRAPH}/${cred.accountId}`;
    const token = cred.accessToken;
    let body: any;
    if (post.mediaKind === "video" && target.options?.format === "reel") return facebookReel(message, post, base, token, f);
    if (post.mediaKind === "video") {
      body = await call("facebook", f, `${base}/videos`, { method: "POST", body: form({ file_url: post.mediaUrls[0], description: message, access_token: token }) }, true);
    } else if (post.mediaKind === "image") {
      body = await call("facebook", f, `${base}/photos`, { method: "POST", body: form({ url: post.mediaUrls[0], caption: message, access_token: token }) }, true);
    } else if (post.mediaKind === "carousel") {
      const ids: string[] = [];
      for (const url of post.mediaUrls) {
        const p = await call("facebook", f, `${base}/photos`, { method: "POST", body: form({ url, published: "false", access_token: token }) });
        ids.push(p.id);
      }
      const attached = Object.fromEntries(ids.map((id, i) => [`attached_media[${i}]`, JSON.stringify({ media_fbid: id })]));
      body = await call("facebook", f, `${base}/feed`, { method: "POST", body: form({ message, access_token: token, ...attached }) }, true);
    } else {
      body = await call("facebook", f, `${base}/feed`, { method: "POST", body: form({ message, access_token: token }) }, true);
    }
    const id = body.post_id ?? body.id;
    return { externalId: id, url: `https://www.facebook.com/${id}` };
  },
};

async function metaContainerPublish(network: "instagram" | "threads", root: string, post: SocialPost, target: SocialPostTarget, cred: SocialAccountCredential, f: FetchLike): Promise<PublishOutcome> {
  const token = cred.accessToken;
  const text = captionFor(post, target);
  const textKey = network === "instagram" ? "caption" : "text";
  const edge = network === "instagram" ? "media" : "threads";
  const base = `${root}/${cred.accountId}`;
  const mediaParams = (url: string, kind: "image" | "video"): Record<string, string> => {
    if (network === "instagram") return kind === "video" ? { media_type: "REELS", video_url: url } : { image_url: url };
    return kind === "video" ? { media_type: "VIDEO", video_url: url } : { media_type: "IMAGE", image_url: url };
  };
  // A Reel goes to the feed too unless this says no: then it is only in the Reels tab.
  const reelOnly: Record<string, string> = network === "instagram" && post.mediaKind === "video" && target.options?.shareToFeed === false ? { share_to_feed: "false" } : {};
  const waitReady = async (id: string) => {
    await pollUntil(async () => {
      const s = await call(network, f, `${root}/${id}?fields=status_code,status&access_token=${encodeURIComponent(token)}`, { method: "GET" });
      if (s.status_code === "ERROR") throw new SocialPublishError(network, `procesamiento falló: ${s.status ?? ""}`, false);
      return s.status_code === "FINISHED" || s.status_code === undefined;
    });
  };
  let creationId: string;
  if (post.mediaKind === "carousel") {
    const children: string[] = [];
    for (const url of post.mediaUrls) {
      const kind = /\.(mp4|mov|m4v)(\?|$)/i.test(url) ? "video" : "image";
      // Meta takes no reels inside an Instagram carousel: a video goes there as VIDEO.
      const item = { ...mediaParams(url, kind), ...(kind === "video" ? { media_type: "VIDEO" } : {}) };
      const c = await call(network, f, `${base}/${edge}`, { method: "POST", body: form({ ...item, is_carousel_item: "true", access_token: token }) });
      await waitReady(c.id);
      children.push(c.id);
    }
    const c = await call(network, f, `${base}/${edge}`, { method: "POST", body: form({ media_type: "CAROUSEL", children: children.join(","), [textKey]: text, access_token: token }) });
    creationId = c.id;
  } else if (post.mediaKind === "none") {
    const c = await call(network, f, `${base}/${edge}`, { method: "POST", body: form({ media_type: "TEXT", [textKey]: text, access_token: token }) });
    creationId = c.id;
  } else {
    const c = await call(network, f, `${base}/${edge}`, { method: "POST", body: form({ ...mediaParams(post.mediaUrls[0], post.mediaKind), ...reelOnly, [textKey]: text, access_token: token }) });
    creationId = c.id;
  }
  await waitReady(creationId);
  // Instagram says it before it publishes. A Reel of Redes KONG with music that it will not take stays here, and it is said once.
  if (network === "instagram" && post.mediaKind === "video" && post.createdBy === KONG_TEAM) { let found = false; for (let turn = 0; turn < 5; turn++) { const check = await call(network, f, `${root}/${creationId}?fields=copyright_check_status&access_token=${encodeURIComponent(token)}`, { method: "GET", signal: AbortSignal.timeout(10_000) }).then(body => body?.copyright_check_status, () => undefined); found = check?.matches_found === true; if (found || check?.status !== "in_progress") break; await new Promise(resolve => setTimeout(resolve, 3_000)); }
    if (found) throw new SocialPublishError(network, "Instagram no acepta la música de este video: no se publicó y no se repite", false); }
  const published = await call(network, f, `${base}/${edge}_publish`, { method: "POST", body: form({ creation_id: creationId, access_token: token }) }, true);
  return { externalId: published.id };
}

export const instagramProvider: SocialProvider = {
  network: "instagram",
  publish: (post, target, cred, f) => metaContainerPublish("instagram", GRAPH, post, target, cred, f),
};

export const threadsProvider: SocialProvider = {
  network: "threads",
  publish: (post, target, cred, f) => metaContainerPublish("threads", THREADS, post, target, cred, f),
};

/** Off unless the published app has SOCIAL_HUB_TIKTOK_INBOX_ENABLED=true. */
export const tiktokInboxOn = (env: Readonly<Record<string, string | undefined>> = process.env) => env.SOCIAL_HUB_TIKTOK_INBOX_ENABLED === "true";
/** TikTok's limit: drafts sent and not published yet, per account, in any 24 hours. */
export const TIKTOK_PENDING_DRAFTS = 5;

/** The job id, or the refusal that TikTok puts in an answer that is formally fine. Neither one: it is not known. */
function tiktokJob(body: any): string {
  const code = body?.error?.code;
  if (code && code !== "ok") throw new SocialPublishError("tiktok", String(code).slice(0, 80), false);
  if (!body?.data?.publish_id) throw new SocialPublishError("tiktok", "no devolvió el número del envío", false, true);
  return body.data.publish_id;
}

export const tiktokProvider: SocialProvider = {
  network: "tiktok",
  resolvePost: resolveTiktokPost,
  metrics: (id, cred, f) => COLLECTORS.tiktok(id, cred, f),
  async publish(post, target, cred, f) {
    const headers = { Authorization: `Bearer ${cred.accessToken}`, "Content-Type": "application/json; charset=UTF-8" };
    const privacy = String(target.options?.privacy ?? "PUBLIC_TO_EVERYONE");
    const title = captionFor(post, target);
    if (target.options?.delivery === "inbox") {
      if (!tiktokInboxOn()) throw new SocialPublishError("tiktok", "los borradores a TikTok están apagados (SOCIAL_HUB_TIKTOK_INBOX_ENABLED)", false);
      if (post.mediaKind !== "video") throw new SocialPublishError("tiktok", "sólo se mandan videos como borrador", false);
      // This request takes the file and nothing else: TikTok gives no field for the text, so the owner pastes it.
      const body = await call("tiktok", f, "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/", {
        method: "POST",
        signal: AbortSignal.timeout(60_000),
        headers,
        body: JSON.stringify({ source_info: { source: "PULL_FROM_URL", video_url: post.mediaUrls[0] } }),
      }, true);
      return { externalId: tiktokJob(body), draft: true };
    }
    if (post.mediaKind === "video") {
      const body = await call("tiktok", f, "https://open.tiktokapis.com/v2/post/publish/video/init/", {
        method: "POST",
        signal: AbortSignal.timeout(60_000),
        headers,
        body: JSON.stringify({ post_info: { title, privacy_level: privacy }, source_info: { source: "PULL_FROM_URL", video_url: post.mediaUrls[0] } }),
      }, true);
      return { externalId: tiktokJob(body) };
    }
    const body = await call("tiktok", f, "https://open.tiktokapis.com/v2/post/publish/content/init/", {
      method: "POST",
      signal: AbortSignal.timeout(60_000),
      headers,
      body: JSON.stringify({
        post_info: { title: title.slice(0, 90), description: title, privacy_level: privacy },
        source_info: { source: "PULL_FROM_URL", photo_images: post.mediaUrls, photo_cover_index: 0 },
        post_mode: "DIRECT_POST",
        media_type: "PHOTO",
      }),
    }, true);
    return { externalId: tiktokJob(body) };
  },
};

/**
 * Everything the hub does on TikTok goes through this one interface: publish, public id and numbers. Today only our own
 * app is here. An approved outside service would be one more entry, chosen with SOCIAL_HUB_TIKTOK_PROVIDER. An unknown
 * name publishes nothing: it never falls back to another route.
 */
export const TIKTOK_PROVIDERS: Readonly<Record<string, SocialProvider>> = Object.freeze({ official: tiktokProvider });

export function tiktokProviderFor(name = "official", options: Readonly<Record<string, SocialProvider>> = TIKTOK_PROVIDERS): SocialProvider {
  const found = Object.hasOwn(options, name) ? options[name] : undefined;
  if (found) return found;
  const refuse = async (): Promise<never> => { throw new SocialPublishError("tiktok", "SOCIAL_HUB_TIKTOK_PROVIDER no es un servicio conocido", false); };
  return { network: "tiktok", publish: refuse, resolvePost: refuse, metrics: refuse };
}

/** First `reason` of a Google API error body (quotaExceeded, uploadLimitExceeded, …). */
export function youtubeErrorCode(body: any): string | undefined {
  return body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? undefined;
}

/** Daily upload ceiling we enforce (the API default quota of 10k units ≈ 6 uploads/day at 1,600 each). */
export const YOUTUBE_DAILY_UPLOAD_CAP = 3;
const NON_RETRYABLE_YT = new Set(["quotaExceeded", "uploadLimitExceeded", "dailyLimitExceeded", "rateLimitExceeded", "forbidden", "insufficientPermissions", "youtubeSignupRequired", "invalidTitle", "invalidDescription"]);

/** Thrown by the YouTube publisher; `code` is the Google reason (or a local one like dailyCapReached). */
export class YoutubePublishError extends SocialPublishError {
  code: string;
  constructor(code: string, message: string, retryable: boolean, unconfirmed = false) {
    super("youtube", `${code}: ${message}`, retryable, unconfirmed);
    this.code = code;
  }
}

async function youtubeFail(res: Response, stage: string): Promise<never> {
  const body: any = await res.json().catch(() => ({}));
  const code = youtubeErrorCode(body) ?? `HTTP_${res.status}`;
  const hint = code === "quotaExceeded" ? "cuota diaria de la YouTube Data API agotada (≈6 subidas/día por defecto); se reinicia a medianoche hora del Pacífico"
    : code === "uploadLimitExceeded" ? "YouTube limitó las subidas de este canal por hoy"
    : String(body?.error?.message ?? stage).slice(0, 200);
  throw new YoutubePublishError(code, hint, !NON_RETRYABLE_YT.has(code) && (res.status === 429 || res.status >= 500));
}

/** Shorts metadata: title ≤100 chars ending in #Shorts, description carries #Shorts too. */
export function youtubeShortsMeta(post: SocialPost, target: SocialPostTarget) {
  const tag = "#Shorts";
  let title = String(target.options?.title ?? "").trim() || captionFor(post, target).split("\n")[0].trim();
  // Never the name of another brand.
  if (!title) throw new YoutubePublishError("invalidTitle", "falta el título del video", false);
  title = title.replace(/[<>]/g, "");
  if (!/#shorts/i.test(title)) title = `${title.slice(0, 100 - tag.length - 1).trimEnd()} ${tag}`;
  title = title.slice(0, 100);
  let description = captionFor(post, target).replace(/[<>]/g, "");
  if (!/#shorts/i.test(description)) description = `${description}\n${tag}`.trim();
  return {
    snippet: { title, description: description.slice(0, 5000), categoryId: String(target.options?.categoryId ?? "10"), tags: ["Shorts"] },
    status: { privacyStatus: String(target.options?.privacy ?? "public"), selfDeclaredMadeForKids: false },
  };
}

export const youtubeProvider: SocialProvider = {
  network: "youtube",
  async publish(post, target, cred, f) {
    if (post.mediaKind !== "video" || !post.mediaUrls[0]) throw new YoutubePublishError("notAVideo", "YouTube Shorts necesita un video vertical", false);
    const media = await sent("youtube", false, () => f(post.mediaUrls[0]));
    if (!media.ok) throw new SocialPublishError("youtube", `no pude descargar el video (${media.status})`, media.status >= 500);
    const bytes = new Uint8Array(await sent("youtube", false, () => media.arrayBuffer()));
    const type = media.headers.get("content-type")?.startsWith("video/") ? media.headers.get("content-type")! : "video/mp4";
    // Resumable upload: 1) create the session with the metadata, 2) PUT the bytes to the session URL.
    const init = await sent("youtube", false, () => f("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
      method: "POST",
      headers: { Authorization: `Bearer ${cred.accessToken}`, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Length": String(bytes.byteLength), "X-Upload-Content-Type": type },
      body: JSON.stringify(youtubeShortsMeta(post, target)),
    }));
    if (!init.ok) await youtubeFail(init, "no se pudo iniciar la subida");
    const location = init.headers.get("location");
    if (!location) throw new YoutubePublishError("noUploadSession", "YouTube no devolvió la URL de subida", true);
    const put = await sent("youtube", true, () => f(location, { method: "PUT", headers: { "Content-Type": type, "Content-Length": String(bytes.byteLength) }, body: bytes }));
    if (silent(put.status)) throw new SocialPublishError("youtube", `HTTP ${put.status} al terminar la subida`, false, true);
    if (!put.ok) await youtubeFail(put, "falló la subida del video");
    const done: any = await put.json().catch(() => ({}));
    if (!done?.id) throw new YoutubePublishError("noVideoId", "YouTube no devolvió el id del video", false, true);
    return { externalId: done.id, url: `https://youtube.com/shorts/${done.id}` };
  },
};

export const xProvider: SocialProvider = {
  network: "x",
  async publish(post, target, cred, f) {
    // Codex task: media upload (v2 /media/upload) and attach media_ids.
    if (post.mediaKind !== "none" && !target.options?.mediaIds) {
      throw new SocialPublishError("x", "subida de media a X aún no implementada (tarea Codex #X-MEDIA)", false);
    }
    const payload: any = { text: captionFor(post, target) };
    if (target.options?.mediaIds) payload.media = { media_ids: String(target.options.mediaIds).split(",") };
    const body = await call("x", f, "https://api.x.com/2/tweets", {
      method: "POST",
      headers: { Authorization: `Bearer ${cred.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }, true);
    return { externalId: body.data.id, url: `https://x.com/i/web/status/${body.data.id}` };
  },
};

export const linkedinProvider: SocialProvider = {
  network: "linkedin",
  async publish(post, target, cred, f) {
    // Codex task: image/video via /rest/images + /rest/videos initializeUpload.
    if (post.mediaKind !== "none") throw new SocialPublishError("linkedin", "media en LinkedIn aún no implementada (tarea Codex #LI-MEDIA)", false);
    const res = await sent("linkedin", true, () => f("https://api.linkedin.com/rest/posts", {
      method: "POST",
      headers: { Authorization: `Bearer ${cred.accessToken}`, "Content-Type": "application/json", "LinkedIn-Version": "202410", "X-Restli-Protocol-Version": "2.0.0" },
      body: JSON.stringify({
        author: cred.accountId, // urn:li:organization:123 or urn:li:person:abc
        commentary: captionFor(post, target),
        visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
      }),
    }));
    if (!res.ok) throw new SocialPublishError("linkedin", `HTTP ${res.status}`, res.status === 429, silent(res.status));
    const id = res.headers.get("x-restli-id") ?? "";
    return { externalId: id, url: id ? `https://www.linkedin.com/feed/update/${id}` : undefined };
  },
};

export const redditProvider: SocialProvider = {
  network: "reddit",
  async publish(post, target, cred, f) {
    const sr = String(target.options?.subreddit ?? "").replace(/^r\//, "");
    const title = String(target.options?.title ?? captionFor(post, target)).slice(0, 300);
    const params: Record<string, string> = { sr, title, api_type: "json", resubmit: "true" };
    if (post.mediaKind === "none") Object.assign(params, { kind: "self", text: captionFor(post, target) });
    else Object.assign(params, { kind: "link", url: post.mediaUrls[0] });
    const body = await call("reddit", f, "https://oauth.reddit.com/api/submit", {
      method: "POST",
      headers: { Authorization: `Bearer ${cred.accessToken}`, "User-Agent": "blackops-social-hub/1.0" },
      body: form(params),
    }, true);
    const errors = body?.json?.errors ?? [];
    if (errors.length) throw new SocialPublishError("reddit", errors.map((e: any[]) => e.join(" ")).join("; "), false);
    return { externalId: body.json.data.name, url: body.json.data.url };
  },
};

export const SOCIAL_PROVIDERS: Record<SocialNetwork, SocialProvider> = {
  facebook: facebookProvider,
  instagram: instagramProvider,
  threads: threadsProvider,
  tiktok: tiktokProvider,
  youtube: youtubeProvider,
  x: xProvider,
  linkedin: linkedinProvider,
  reddit: redditProvider,
};

/**
 * Env credential store: SOCIAL_HUB_ACCOUNTS='[{"network":"facebook","accountId":"123","tokenEnv":"FB_PAGE_TOKEN"}]'
 * Tokens stay in env/secrets; this file never stores them.
 */
export function envCredentialStore(env: NodeJS.ProcessEnv = process.env): SocialCredentialStore {
  const list = accountList(env);
  return {
    async get(network, accountId) {
      const row = list.find((a) => a.network === network && a.accountId === accountId);
      const token = row ? env[row.tokenEnv] : undefined;
      return row && token ? { network, accountId, accessToken: token } : null;
    },
  };
}

export function listEnvAccounts(env: NodeJS.ProcessEnv = process.env) {
  const list = accountList(env);
  return list.map((a) => ({ network: a.network, accountId: a.accountId, brand: a.brand, handle: a.handle, tokenEnv: a.tokenEnv, connected: Boolean(env[a.tokenEnv]) }));
}

/** Imported Metricool accounts + any extra from SOCIAL_HUB_ACCOUNTS (env wins on duplicates). */
function accountList(env: NodeJS.ProcessEnv): Array<{ network: SocialNetwork; accountId: string; tokenEnv: string; brand?: string; handle?: string }> {
  let extra: Array<{ network: SocialNetwork; accountId: string; tokenEnv: string; brand?: string }> = [];
  try { extra = JSON.parse(env.SOCIAL_HUB_ACCOUNTS ?? "[]"); } catch { extra = []; }
  const key = (a: { network: string; accountId: string }) => `${a.network}:${a.accountId}`;
  const seen = new Set(extra.map(key));
  return [...extra, ...METRICOOL_IMPORTED_ACCOUNTS.filter((a) => !seen.has(key(a)))];
}
