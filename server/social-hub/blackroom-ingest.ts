// Black Room clip ingestion helpers (pure, no I/O): own-channel YouTube feed, yt-dlp args and failure codes,
// multi-network targets with per-network daily caps and captions. Used by script/blackroom-cloud-clips.ts.
import type { SocialNetwork, SocialPostTarget } from "../../shared/social-hub";
import { NETWORK_CAPABILITIES } from "../../shared/social-hub";

/** Black Room's own channel (@blackroom_us). The agent never ingests any other channel. */
export const BLACKROOM_YT_CHANNEL_ID = "UCi__qHBfHLlYg0fu86BUA8g";
export const BLACKROOM_YT_HANDLE = "@blackroom_us";
export const YT_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
/** A DJ set is long; anything shorter (shorts, teasers, promos) is not clipped. */
export const MIN_SET_SECONDS = 15 * 60;

export interface YoutubeFeedVideo { id: string; title: string; publishedAt: string }

/** RSS feeds for the channel: long-form uploads playlist (UULF…) first, whole channel as fallback. */
export function blackRoomFeedUrls(): string[] {
  return [
    `https://www.youtube.com/feeds/videos.xml?playlist_id=UULF${BLACKROOM_YT_CHANNEL_ID.slice(2)}`,
    `https://www.youtube.com/feeds/videos.xml?channel_id=${BLACKROOM_YT_CHANNEL_ID}`,
  ];
}

const xmlText = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();

/** Parses a YouTube Atom feed. Entries whose yt:channelId is not Black Room's are dropped. */
export function parseYoutubeFeed(xml: string): YoutubeFeedVideo[] {
  const out: YoutubeFeedVideo[] = [];
  for (const m of String(xml || "").matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const id = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(e)?.[1]?.trim() || "";
    const channel = /<yt:channelId>([^<]+)<\/yt:channelId>/.exec(e)?.[1]?.trim() || "";
    if (!YT_VIDEO_ID.test(id) || channel !== BLACKROOM_YT_CHANNEL_ID) continue;
    if (out.some((v) => v.id === id)) continue;
    out.push({ id, title: xmlText(/<title>([\s\S]*?)<\/title>/.exec(e)?.[1] || ""), publishedAt: /<published>([^<]+)<\/published>/.exec(e)?.[1]?.trim() || "" });
  }
  return out;
}

/** True only for yt-dlp metadata of a video uploaded by Black Room's own channel. */
export function isOwnChannelVideo(meta: { channel_id?: unknown } | null | undefined): boolean {
  return String(meta?.channel_id || "") === BLACKROOM_YT_CHANNEL_ID;
}

export type YoutubeReason =
  | "YOUTUBE_BLOCKED_RUNNER" | "YOUTUBE_VIDEO_UNAVAILABLE" | "YOUTUBE_FORMAT_UNAVAILABLE" | "YTDLP_MISSING" | "YOUTUBE_DOWNLOAD_FAILED"
  | "YOUTUBE_FEED_UNAVAILABLE" | "YOUTUBE_NOT_OWN_CHANNEL" | "YOUTUBE_TOO_SHORT" | "YOUTUBE_ALREADY_PROCESSED"
  | "YOUTUBE_DUPLICATE_OF_DRIVE_SET" | "YOUTUBE_DJ_UNKNOWN";

/** Maps a yt-dlp failure to a reason code. A block is about the runner (stop trying YouTube today), not the video. */
export function classifyYtDlpFailure(text: string): YoutubeReason {
  const t = String(text || "");
  if (/ENOENT|not found: yt-dlp|command not found/i.test(t)) return "YTDLP_MISSING";
  if (/confirm you.?re not a bot|Sign in to confirm|HTTP Error 429|Too Many Requests|HTTP Error 403|po[_ ]?token|cookies.*(required|authentication)|LOGIN_REQUIRED|unusual traffic|blocked it in your country|content isn.?t available, try again later/i.test(t)) return "YOUTUBE_BLOCKED_RUNNER";
  // The video exists but yt-dlp got no usable stream (old yt-dlp, no JS runtime, or a selector nothing matches): not "unavailable".
  if (/Requested format is not available|No video formats found|Only images are available/i.test(t)) return "YOUTUBE_FORMAT_UNAVAILABLE";
  if (/Private video|Video unavailable|members-only|has been removed|Premieres in|live event will begin|is not available/i.test(t)) return "YOUTUBE_VIDEO_UNAVAILABLE";
  return "YOUTUBE_DOWNLOAD_FAILED";
}
export const isRunnerBlock = (reason: YoutubeReason) => reason === "YOUTUBE_BLOCKED_RUNNER" || reason === "YTDLP_MISSING";
/** Reasons that are about this run's yt-dlp setup, not one video: stop trying YouTube for the run and do not count it against the video. */
export const stopsYoutubeForRun = (reason: YoutubeReason) => isRunnerBlock(reason) || reason === "YOUTUBE_FORMAT_UNAVAILABLE";

// Current YouTube extraction needs a JavaScript runtime; both are named so whichever the runner has is used.
const YTDLP_COMMON = ["--ignore-config", "--no-playlist", "--js-runtimes", "deno", "--js-runtimes", "node", "--socket-timeout", "30", "--retries", "3"];
export const youtubeWatchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
/** Metadata only: no format selector, and a video with no downloadable formats still returns its JSON (checked by `ytDlpFormatSummary`). */
export function ytDlpMetaArgs(id: string): string[] {
  if (!YT_VIDEO_ID.test(id)) throw new Error("ID de YouTube inválido.");
  return [...YTDLP_COMMON, "--skip-download", "--ignore-no-formats-error", "--dump-json", youtubeWatchUrl(id)];
}
export function ytDlpListFormatsArgs(id: string): string[] {
  if (!YT_VIDEO_ID.test(id)) throw new Error("ID de YouTube inválido.");
  return [...YTDLP_COMMON, "--skip-download", "--ignore-no-formats-error", "--list-formats", youtubeWatchUrl(id)];
}
export const YTDLP_FORMAT_SELECTOR = "bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b";
/** Whole set, 1080p or lower when there is one (otherwise the best there is), merged to mp4. */
export function ytDlpDownloadArgs(id: string, out: string): string[] {
  if (!YT_VIDEO_ID.test(id)) throw new Error("ID de YouTube inválido.");
  return [...YTDLP_COMMON, "--fragment-retries", "5", "--concurrent-fragments", "4", "-f", YTDLP_FORMAT_SELECTOR,
    "--merge-output-format", "mp4", "--force-overwrites", "-o", out, youtubeWatchUrl(id)];
}
/** Counts of what yt-dlp found, from --dump-json. Only ids, never URLs (format URLs carry signed tokens). */
export function ytDlpFormatSummary(meta: { formats?: unknown } | null | undefined): { video: number; audio: number; images: number; maxHeight: number; ids: string } {
  const formats = Array.isArray(meta?.formats) ? (meta!.formats as any[]) : [];
  const has = (v: unknown) => !!v && v !== "none";
  const video = formats.filter((f) => has(f?.vcodec));
  const audio = formats.filter((f) => has(f?.acodec));
  return {
    video: video.length, audio: audio.length, images: formats.filter((f) => !has(f?.vcodec) && !has(f?.acodec)).length,
    maxHeight: Math.max(0, ...video.map((f) => Number(f?.height) || 0)),
    ids: formats.map((f) => String(f?.format_id ?? "?").replace(/[^\w.-]/g, "")).slice(0, 40).join(","),
  };
}
/** yt-dlp output safe for logs: single line, no URLs (signed stream URLs), no cookie file path contents. */
export function redactYtDlpOutput(text: string, max = 600): string {
  return String(text || "").replace(/https?:\/\/\S+/g, (u) => (/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(u) ? u : "[url]")).replace(/\s+/g, " ").trim().slice(-max);
}

export interface YoutubeLedgerEntry { title: string; dj: string; processedAt: string; driveId?: string; skipped?: YoutubeReason }

export interface KnownDriveSet { dj: string; at: string | null }
/** A YouTube upload within this window of the same DJ's Drive set is the same set; a later one is a new set. */
export const SAME_SET_WINDOW_DAYS = 30;

/**
 * Feed videos still worth trying: not processed (ledger), a DJ name can be read from the title, and it is not the
 * same set as one Robert already put in Drive by hand (same DJ, published no later than 30 days after that file).
 */
export function selectYoutubeCandidates<T extends YoutubeFeedVideo>(
  videos: T[], ledger: Record<string, YoutubeLedgerEntry | undefined>, djOf: (title: string) => string, driveSets: KnownDriveSet[],
): { candidates: Array<T & { dj: string }>; skipped: Array<{ id: string; title: string; reason: YoutubeReason }> } {
  const sameAsDrive = (dj: string, publishedAt: string) => driveSets.some((d) => {
    if (d.dj.toLowerCase() !== dj.toLowerCase()) return false;
    const ref = Date.parse(d.at || ""), pub = Date.parse(publishedAt || "");
    return !Number.isFinite(ref) || !Number.isFinite(pub) || pub <= ref + SAME_SET_WINDOW_DAYS * 86_400_000;
  });
  const candidates: Array<T & { dj: string }> = [];
  const skipped: Array<{ id: string; title: string; reason: YoutubeReason }> = [];
  for (const v of videos) {
    const dj = djOf(v.title);
    const reason: YoutubeReason | null = ledger[v.id] ? "YOUTUBE_ALREADY_PROCESSED" : !dj ? "YOUTUBE_DJ_UNKNOWN" : sameAsDrive(dj, v.publishedAt) ? "YOUTUBE_DUPLICATE_OF_DRIVE_SET" : null;
    if (reason) skipped.push({ id: v.id, title: v.title, reason }); else candidates.push({ ...v, dj });
  }
  return { candidates, skipped };
}

// ---- Multi-network publishing ----
export const CLIP_NETWORKS = ["facebook", "instagram", "tiktok", "youtube"] as const;
export type ClipNetwork = (typeof CLIP_NETWORKS)[number];
export interface HubAccount { network: string; accountId: string; label?: string | null }
/** Black Room account ids known from the Metricool import (labels are matched too). */
const KNOWN_BLACKROOM_IDS = new Set(["1290355464151585", "blackroom.clipss", BLACKROOM_YT_CHANNEL_ID]);
const isBlackRoomAccount = (a: HubAccount) => /black\s*room/i.test(`${a.label || ""} ${a.accountId || ""}`) || KNOWN_BLACKROOM_IDS.has(String(a.accountId));

/** One connected Black Room account per clip network (first match wins). */
export function blackRoomAccounts(accounts: HubAccount[]): Partial<Record<ClipNetwork, HubAccount>> {
  const out: Partial<Record<ClipNetwork, HubAccount>> = {};
  for (const n of CLIP_NETWORKS) {
    const hit = (accounts || []).find((a) => a.network === n && isBlackRoomAccount(a));
    if (hit) out[n] = hit;
  }
  return out;
}
export const missingNetworks = (connected: Partial<Record<ClipNetwork, HubAccount>>) => CLIP_NETWORKS.filter((n) => !connected[n]);

export const DEFAULT_NETWORK_CAPS: Record<ClipNetwork, number> = { facebook: 4, instagram: 3, tiktok: 3, youtube: 3 };
/** Clips per day per network. BLACKROOM_CLOUD_CAP_<NETWORK>=0 turns a network off. */
export function networkCaps(env: Record<string, string | undefined> = process.env): Record<ClipNetwork, number> {
  const out = { ...DEFAULT_NETWORK_CAPS };
  for (const n of CLIP_NETWORKS) {
    const raw = env[`BLACKROOM_CLOUD_CAP_${n.toUpperCase()}`];
    const v = Number(raw);
    if (raw !== undefined && raw !== "" && Number.isFinite(v)) out[n] = Math.min(10, Math.max(0, Math.floor(v)));
  }
  return out;
}

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`);

/** Caption per network. `setUrl` (the full set on Black Room's channel) is added where links are useful. */
export function clipCaption(network: ClipNetwork, dj: string, setUrl?: string): string {
  const max = NETWORK_CAPABILITIES[network as SocialNetwork].maxCaptionChars;
  const full = setUrl ? `\nSet completo: ${setUrl}` : "";
  if (network === "instagram") return clip(`${dj} en Black Room 🔊\nSet completo en YouTube: ${BLACKROOM_YT_HANDLE}\n#blackroom #blackroomradio #dj #djset #techno #housemusic #reels`, max);
  if (network === "tiktok") return clip(`${dj} en Black Room 🔊 #blackroom #dj #djset #techno #housemusic #fyp`, max);
  if (network === "youtube") return clip(`${dj} en Black Room Radio.${full}\n#Shorts #blackroom #dj #techno #housemusic`, max);
  return clip(`${dj} en Black Room 🔊${full}\n#blackroom #dj #techno #housemusic`, max);
}
export const shortsTitle = (dj: string) => clip(`${dj} en Black Room`, 91) + " #Shorts";

/**
 * Targets for one clip on `day`: every connected Black Room network that still has room under its daily cap.
 * `usedOnDay` = clips already scheduled that day per network.
 */
export function clipTargets(
  connected: Partial<Record<ClipNetwork, HubAccount>>, dj: string, usedOnDay: Partial<Record<ClipNetwork, number>>,
  caps: Record<ClipNetwork, number> = DEFAULT_NETWORK_CAPS, setUrl?: string,
): SocialPostTarget[] {
  const targets: SocialPostTarget[] = [];
  for (const n of CLIP_NETWORKS) {
    const acc = connected[n];
    if (!acc || (usedOnDay[n] || 0) >= caps[n]) continue;
    const t: SocialPostTarget = { network: n, accountId: String(acc.accountId), caption: clipCaption(n, dj, setUrl) };
    if (n === "youtube") t.options = { title: shortsTitle(dj), privacy: "public" };
    targets.push(t);
  }
  return targets;
}
