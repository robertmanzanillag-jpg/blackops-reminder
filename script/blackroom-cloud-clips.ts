// Black Room cloud clip agent (GitHub Actions, $0 AI).
// 1) Take the newest long DJ set from Black Room's OWN YouTube channel (@blackroom_us, never third-party videos),
// 2) put a working copy in the Drive sets folder, 3) find the drops and render vertical 15/30/60 s clips with ffmpeg,
// 4) schedule them in the Social Hub on every connected Black Room network (Facebook, Instagram, TikTok, YouTube Shorts),
// 5) once the clips are out, trash the working copy the agent uploaded.
// If YouTube blocks the runner, a reason code is recorded and the run falls back to sets already in Drive.
// Rules: 3-5 clips per day, per-network daily caps, the same DJ never within 15 days, a set (YouTube video id or
// Drive file) is never clipped twice, several clips per set on different days (16 days apart).
// Sets Robert uploaded by hand stay in Drive unless BLACKROOM_CLOUD_TRASH_PROCESSED=true (trash is recoverable 30 days).
import { execFile } from "node:child_process";
import { appendFile, open, mkdtemp, readFile, rm, stat, statfs, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { buildBlackRoomRenderArgs, parseBlackRoomEnergySamples, type BlackRoomEnergySample } from "../server/blackroom-deterministic-editor";
import { zonedToIso } from "../server/social-hub/metricool-calendar";
import {
  BLACKROOM_YT_CHANNEL_ID, BLACKROOM_YT_HANDLE, CLIP_NETWORKS, MIN_SET_SECONDS, blackRoomAccounts, blackRoomFeedUrls, classifyYtDlpFailure, clipTargets,
  isOwnChannelVideo, isRunnerBlock, missingNetworks, networkCaps, parseYoutubeFeed, redactYtDlpOutput, selectYoutubeCandidates, stopsYoutubeForRun, youtubeWatchUrl, ytDlpDownloadArgs,
  ytDlpFormatSummary, ytDlpListFormatsArgs, ytDlpMetaArgs,
  type ClipNetwork, type HubAccount, type YoutubeFeedVideo, type YoutubeLedgerEntry, type YoutubeReason,
} from "../server/social-hub/blackroom-ingest";

const execRun = promisify(execFile);
/** Strips bearer tokens from text (execFile's "Command failed: …" message echoes every arg, including -headers). */
export function redactBearer(text: string): string { return text.replace(/Bearer\s+[^\s\\"']+/gi, "Bearer [redacted]"); }
const run = async (cmd: string, args: string[], opts: any = {}) => {
  try { return await execRun(cmd, args, opts) as unknown as { stdout: string; stderr: string }; }
  catch (e: any) { const err = new Error(redactBearer(String(e?.message || e))); (err as any).stderr = redactBearer(String(e?.stderr || "")); throw err; }
};
const BASE = (process.env.SOCIAL_HUB_URL || "https://robplanner.replit.app").replace(/\/$/, "");
const TOKEN = process.env.SOCIAL_HUB_AGENT_TOKEN || "";
const AGENT = "blackroom-cloud";
const TZ = "America/New_York";
const PER_DAY = Math.min(5, Math.max(3, Number(process.env.BLACKROOM_CLOUD_POSTS_PER_DAY || 4)));
const DAYS_AHEAD = Math.min(7, Math.max(1, Number(process.env.BLACKROOM_CLOUD_DAYS_AHEAD || 2)));
const CLIPS_PER_SET = Math.min(4, Math.max(1, Number(process.env.BLACKROOM_CLOUD_CLIPS_PER_SET || 3)));
const MAX_SETS_PER_RUN = Number(process.env.BLACKROOM_CLOUD_MAX_SETS_PER_RUN || 2);
const DRY = process.env.BLACKROOM_CLOUD_DRY_RUN === "true";
/** Robert's 5-9 GB masters are never trashed unless this is explicitly "true". */
export const trashProcessedEnabled = (env: Record<string, string | undefined> = process.env) => env.BLACKROOM_CLOUD_TRASH_PROCESSED === "true";
export const COOLDOWN_DAYS = 15;
/** A set's clips all land within this many days of its first day. */
export const SET_WINDOW_DAYS = 10;
/** The hub's public edge answers 413 above ~32 MB (a 58 MB 60 s clip failed on 2026-12-02), so cloud clips stay small. */
export const CLIP_MAX_BYTES = 30 * 2 ** 20;
export const CLOUD_VIDEO_BITRATE = "3M";
/** 3 Mb/s video + 128 kb/s audio: a 60 s vertical clip is ~23 MB. */
export function cloudRenderArgs(args: string[], bitrate = CLOUD_VIDEO_BITRATE): string[] {
  return args.map((a, i) => (args[i - 1] === "-b:v" || args[i - 1] === "-maxrate") ? bitrate : args[i - 1] === "-bufsize" ? "6M" : a);
}
export const SLOT_HOURS = ["12:00", "15:00", "18:00", "21:00", "10:00"];
// Mostly 20-60 s; one 15 s learning test per set.
export const DURATIONS = [30, 60, 15, 45];

/** `networks` = where the clip was scheduled. Records from before multi-network publishing went to Facebook only. */
export interface ClipRecord { postId: string; publishAt: string; day: string; duration: number; offset: number; networks?: string[] }
/**
 * Keyed in CloudState.sets by Drive file id (sets found in Drive) or `yt:<videoId>` (sets taken from YouTube).
 * `driveId` + `agentUploaded` = the working copy the agent itself put in Drive, the only kind it trashes on its own.
 */
export interface SetRecord { name: string; dj: string; processedAt: string; clips: ClipRecord[]; trashedAt?: string; completedAt?: string; youtubeId?: string; driveId?: string; agentUploaded?: boolean }
/**
 * `fails` counts real per-set failures. Legacy `failures` also counted Drive quota errors, so it is no longer read.
 * `youtube` = every YouTube video id already clipped (never re-clipped), `lastYoutube` = last ingestion outcome.
 */
export interface CloudState {
  sets: Record<string, SetRecord>; failures: Record<string, number>; fails?: Record<string, number>;
  youtube?: Record<string, YoutubeLedgerEntry>;
  lastYoutube?: { at: string; reason: YoutubeReason | "OK" | "NO_NEW_VIDEOS"; detail?: string };
}
export const ytKey = (videoId: string) => `yt:${videoId}`;
export const clipNetworks = (c: ClipRecord): string[] => c.networks ?? ["facebook"];
/** Office controls written by /api/blackroom-bridge (read-only here): pause, publishing schedule, Mac bridge devices. */
export interface ClipsControl { clips?: { paused?: boolean; schedule?: { days?: number[]; times?: string[]; perDay?: number } }; devices?: Array<{ revokedAt?: string | null }>; bridge?: { paused?: boolean } }
export interface PublishPlan { days: number[]; times: string[] }
/** Robert's schedule from the office (days 0=Sunday..6, HH:MM in New York, posts per day), or the defaults. */
export function publishPlan(control: ClipsControl | null | undefined, perDayDefault = PER_DAY): PublishPlan {
  const sc = control?.clips?.schedule;
  const days = (sc?.days || []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  const times = (sc?.times || []).filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)).sort();
  if (!days.length || !times.length) return { days: [0, 1, 2, 3, 4, 5, 6], times: SLOT_HOURS.slice(0, perDayDefault).sort() };
  const n = Math.max(1, Math.min(times.length, Math.floor(Number(sc?.perDay) || times.length)));
  return { days, times: times.slice(0, n) };
}
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
export const isPublishDay = (plan: PublishPlan, day: string) => plan.days.includes(weekday(day));
/** First publishing day on or after `day` (at most a week later). */
export function rollToPublishDay(plan: PublishPlan, day: string): string {
  for (let i = 0; i < 7; i++) { const d = addDays(day, i); if (isPublishDay(plan, d)) return d; }
  return day;
}
/** The Mac bridge is in charge of YouTube downloads when an active (not revoked) Mac is registered. */
export const macBridgeActive = (control: ClipsControl | null | undefined) => (control?.devices || []).some((d) => !d?.revokedAt);
export interface BridgeDriveFile { id: string; name: string; size: number | null; createdTime?: string | null; agentUploaded?: boolean; youtubeVideoId?: string | null; source?: string | null; youtubePublishedAt?: string | null }
/** Sets the Mac bridge uploaded and the cloud has not clipped yet (keyed by YouTube id, never clipped twice). */
export function macBridgeSets<T extends BridgeDriveFile>(files: T[], state: Pick<CloudState, "youtube" | "sets">): T[] {
  return files.filter((f) => f.agentUploaded && f.source === "mac-bridge" && /^[A-Za-z0-9_-]{11}$/.test(String(f.youtubeVideoId || ""))
    && !state.youtube?.[f.youtubeVideoId!] && !state.sets[ytKey(f.youtubeVideoId!)]);
}
/** Clips already scheduled on `day`, per network. */
export function networkUseOnDay(state: CloudState, day: string): Partial<Record<ClipNetwork, number>> {
  const out: Partial<Record<ClipNetwork, number>> = {};
  for (const s of Object.values(state.sets)) for (const c of s.clips) if (c.day === day) for (const n of clipNetworks(c)) out[n as ClipNetwork] = (out[n as ClipNetwork] || 0) + 1;
  return out;
}
/** A set's clips are finished once none is still waiting: published everywhere, on some networks, or cancelled. */
export const CLIP_DONE_STATUSES = ["published", "partially_published", "cancelled"];
export type TrashDecision = "agent-copy" | "manual-master" | "keep";
/**
 * Which Drive file (if any) goes to the trash when a set is finished. The agent's own working copy always goes;
 * a set Robert uploaded by hand only with BLACKROOM_CLOUD_TRASH_PROCESSED=true.
 */
export function trashDecision(key: string, rec: Pick<SetRecord, "driveId" | "agentUploaded" | "youtubeId">, trashManual: boolean): { decision: TrashDecision; driveId: string | null } {
  if (rec.agentUploaded && rec.driveId) return { decision: "agent-copy", driveId: rec.driveId };
  if (rec.youtubeId || key.startsWith("yt:")) return { decision: "keep", driveId: null };
  return trashManual ? { decision: "manual-master", driveId: key } : { decision: "keep", driveId: null };
}

/**
 * DJ name from a Drive filename: "SET BLACKROOM RADIO RYZIO.mp4" -> "Ryzio", "SET HANNAH BR RADIO X YOUTH.mp4" -> "Hannah",
 * " 01 LUCÍA REINA - DJ SET at Black Room Radio.mp4" -> "Lucía Reina". Returns "" when nothing but noise words is left.
 */
export function parseSetDj(filename: string): string {
  const words = String(filename || "").normalize("NFC")
    .replace(/\.[a-z0-9]{2,4}$/i, "")
    .replace(/[^\p{L}\p{N}'&.]+/gu, " ")
    .replace(/\bblack\s+room\b/gi, " ").replace(/\bx\s+youth\b/gi, " ").replace(/\bdj\s+sets?\b/gi, " ")
    .split(" ")
    .filter((w) => w && !/^(?:sets?|editado|edit|br|blackroom|radio|youth|at|final|v?\d+)$/i.test(w));
  return words.map((w) => w.charAt(0).toLocaleUpperCase("es") + w.slice(1).toLocaleLowerCase("es")).join(" ").slice(0, 80);
}
/** DJ name from a YouTube title: "RYZIO - DJ Set at Black Room Radio | Miami" -> "Ryzio"; "Black Room Radio 012 - Ryzio" -> "Ryzio". */
export function youtubeDj(title: string): string {
  const parts = String(title || "").split(/\s+[-–—|]\s+|\s+DJ\s+Set\b/i).map((p) => parseSetDj(p)).filter(Boolean);
  return parts[0] || parseSetDj(title);
}
/** Drive's per-file/per-user daily download quota: nothing to fix, retry tomorrow. */
export const isDownloadQuotaError = (message: string) => /downloadQuotaExceeded/i.test(String(message || ""));
export interface RunTally { attempted: number; ok: number; failed: number; quota: boolean }
/** Exit 1 only when every attempted set failed for a real reason; a Drive download quota is a soft "retry tomorrow". */
export function runOutcome(t: RunTally): { exitCode: 0 | 1; warning: string | null } {
  if (t.quota) return { exitCode: 0, warning: `Drive agotó la cuota de descarga (downloadQuotaExceeded); corté la corrida para no gastar más cuota. Reintento mañana. Sets listos hoy: ${t.ok}.` };
  if (t.attempted > 0 && t.ok === 0) return { exitCode: 1, warning: `Fallaron los ${t.failed} sets intentados; no se programó ningún clip.` };
  if (t.failed > 0) return { exitCode: 0, warning: `Fallaron ${t.failed} de ${t.attempted} sets.` };
  return { exitCode: 0, warning: null };
}

const dayMs = 86_400_000;
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * dayMs).toISOString().slice(0, 10);
const todayEt = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());

/** DJs that already have a clip within ±15 days of `day`. */
export function djsOnCooldown(state: CloudState, day: string): Set<string> {
  const t = Date.parse(`${day}T12:00:00Z`);
  const out = new Set<string>();
  for (const s of Object.values(state.sets)) for (const c of s.clips) {
    if (Math.abs(Date.parse(`${c.day}T12:00:00Z`) - t) < COOLDOWN_DAYS * dayMs) out.add(s.dj.toLowerCase());
  }
  return out;
}
export const clipsOnDay = (state: CloudState, day: string) => Object.values(state.sets).reduce((n, s) => n + s.clips.filter((c) => c.day === day).length, 0);

/**
 * Days a new set's clips would land on, or null if the DJ would repeat inside the cooldown.
 * The 15-day rule is between sets of the same DJ: one set's clips go on consecutive publishing days (one clip per
 * day, only on days with a free slot in the office schedule), so other DJs' sets fill the rest of each day.
 */
export function planSetDays(state: CloudState, dj: string, firstDay: string, count = CLIPS_PER_SET, plan?: PublishPlan): string[] | null {
  if (djsOnCooldown(state, firstDay).has(dj.toLowerCase())) return null;
  const perDay = plan ? plan.times.length : PER_DAY;
  const days: string[] = [];
  for (let i = 0; i < SET_WINDOW_DAYS && days.length < count; i++) {
    const d = addDays(firstDay, i);
    if (plan && !isPublishDay(plan, d)) continue;
    if (clipsOnDay(state, d) < perDay) days.push(d);
  }
  return days.length ? days : null;
}

/**
 * Posts this agent queued in the hub that no set record knows about (a set failed after some clips were already
 * scheduled). They are adopted as `orphan:<postId>` records so the day's slots, network caps and the DJ's 15-day
 * rule count them, and the set is not clipped again on top of them.
 */
export function adoptOrphanPosts(state: CloudState, posts: Array<{ id: string; status?: string; publishAt?: string; caption?: string; targets?: Array<{ network?: string }> }>, tz = TZ): number {
  const known = new Set(Object.values(state.sets).flatMap((s) => s.clips.map((c) => c.postId)));
  let n = 0;
  for (const p of posts) {
    if (!p?.id || known.has(p.id) || !p.publishAt || ["cancelled", "failed"].includes(String(p.status))) continue;
    const dj = String(p.caption || "").split(" en Black Room")[0].trim();
    if (!dj) continue;
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(p.publishAt));
    state.sets[`orphan:${p.id}`] = { name: dj, dj, processedAt: new Date().toISOString(), clips: [{ postId: p.id, publishAt: p.publishAt, day, duration: 0, offset: 0, networks: (p.targets || []).map((t) => String(t.network)) }] };
    n++;
  }
  return n;
}

/** Strongest distinct energy rises (drops), at least `gap` s apart, leaving room for the clip. */
export function pickDrops(samples: BlackRoomEnergySample[], total: number, count: number, maxDur = 60, gap = 180): number[] {
  const rises: Array<{ t: number; rise: number }> = [];
  for (let i = 4; i < samples.length; i++) {
    const before = (samples[i - 4].rmsDb + samples[i - 3].rmsDb + samples[i - 2].rmsDb) / 3;
    rises.push({ t: samples[i].timeSeconds, rise: samples[i].rmsDb - before });
  }
  rises.sort((a, b) => b.rise - a.rise);
  const picks: number[] = [];
  for (const r of rises) {
    if (r.t < 60 || r.t > total - maxDur - 5) continue; // skip intros and the very end
    if (picks.every((p) => Math.abs(p - r.t) >= gap)) picks.push(r.t);
    if (picks.length >= count) break;
  }
  return picks.map((t) => Math.max(0, Math.round((t - 2) * 10) / 10)); // start 2 s before the drop
}

/** Error text for a Social Hub reply that is not what the worker expects (status, path, content-type, final URL). */
export function describeBadReply(method: string, p: string, r: { status: number; url?: string; redirected?: boolean; headers: { get(n: string): string | null } }, body: string): string {
  const ct = r.headers.get("content-type") || "(none)";
  const loc = r.headers.get("location");
  const where = loc ? ` location=${loc}` : r.redirected && r.url ? ` redirected-to=${r.url}` : "";
  const hint = /text\/html/i.test(ct) ? " (HTML: SPA fallback, proxy/CDN page or redirect, not the agent API; check SOCIAL_HUB_URL)" : "";
  return `${method} ${p} -> ${r.status} content-type=${ct}${where}${hint} ${body.replace(/\s+/g, " ").slice(0, 200)}`;
}
async function api(p: string, init: RequestInit = {}) {
  const method = init.method || "GET";
  // Manual redirects: following one silently can land on an HTML page (and drop the bearer cross-origin).
  const r = await fetch(`${BASE}${p}`, { redirect: "manual", ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers || {}) } });
  if (!r.ok) throw new Error(describeBadReply(method, p, r, await r.text().catch(() => "")));
  return r;
}
const json = async (p: string, init?: RequestInit) => {
  const r = await api(p, init);
  const body = await r.text();
  if (!/json/i.test(r.headers.get("content-type") || "")) throw new Error(describeBadReply(init?.method || "GET", p, r, body));
  try { return JSON.parse(body); } catch { throw new Error(describeBadReply(init?.method || "GET", p, r, body)); }
};
const saveState = (s: CloudState) => DRY ? Promise.resolve() : api(`/social-hub-agent/state/${AGENT}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(s) });

/** ffmpeg input args that read the set straight from the Social Hub over HTTP (Range seeks, no 9 GB download to disk). */
export function httpInputArgs(url: string, token: string): string[] {
  return ["-headers", `Authorization: Bearer ${token}\r\n`, "-reconnect", "1", "-reconnect_on_network_error", "1", "-reconnect_delay_max", "10", "-seekable", "1", "-i", url];
}
/** Swaps "-i <src>" in prebuilt ffmpeg args for the HTTP input args. */
export function withHttpInput(args: string[], url: string, token: string): string[] {
  const i = args.indexOf("-i");
  return i < 0 ? args : [...args.slice(0, i), ...httpInputArgs(url, token), ...args.slice(i + 2)];
}

export interface SetSource { url: string; token: string; direct: boolean }
/**
 * Prefers a short-lived Google token + googleapis.com media URL (no gigabytes through the Replit proxy).
 * Falls back to the Social Hub stream for deploys without /direct. Re-fetched per ffmpeg run so the 1 h token never expires mid-set.
 */
export function pickSetSource(base: string, id: string, hubToken: string, direct: { url?: string; accessToken?: string } | null): SetSource {
  if (direct?.url && /^https:\/\/www\.googleapis\.com\/drive\/v3\/files\//.test(direct.url) && direct.accessToken) return { url: direct.url, token: direct.accessToken, direct: true };
  return { url: `${base}/social-hub-agent/drive/sets/${id}`, token: hubToken, direct: false };
}
async function setSource(id: string): Promise<SetSource> {
  let direct: any = null;
  try { direct = await json(`/social-hub-agent/drive/sets/${id}/direct`); } catch (e: any) { console.warn(`Sin acceso directo a Drive, uso el proxy: ${String(e?.message || e).slice(0, 200)}`); }
  return pickSetSource(BASE, id, TOKEN, direct);
}

/** Drive error reason from a JSON error body ({error:{errors:[{reason}],message}}); never includes the token. */
export function driveErrorReason(status: number, body: string): string {
  try {
    const e = JSON.parse(body)?.error;
    const reason = e?.errors?.[0]?.reason || e?.status || "";
    return `HTTP ${status}${reason ? ` reason=${reason}` : ""}${e?.message ? ` message=${String(e.message).slice(0, 200)}` : ""}`;
  } catch { return `HTTP ${status} ${redactBearer(body.replace(/\s+/g, " ").slice(0, 200))}`; }
}
/** Retry transient Drive failures: 429, 5xx, and 403 rate/quota reasons. Not 403 forbidden/notFound/abusive. */
export function isRetryableDrive(status: number, reason: string): boolean {
  if (status === 429 || status >= 500) return true;
  return status === 403 && /rateLimitExceeded|userRateLimitExceeded|backendError|sharingRateLimitExceeded/i.test(reason);
}
export const backoffMs = (attempt: number) => Math.min(120_000, 2_000 * 2 ** attempt) + Math.floor(Math.random() * 1000);
export const CHUNK_BYTES = 256 * 1024 * 1024;
/** Drive resumable chunks must be multiples of 256 KiB. */
export const UPLOAD_CHUNK_BYTES = 64 * 1024 * 1024;
/** Byte ranges for a resumable chunked download, starting at `from`. */
export function chunkRanges(size: number, from = 0, chunk = CHUNK_BYTES): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let a = from; a < size; a += chunk) out.push([a, Math.min(size, a + chunk) - 1]);
  return out;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Downloads a set once to the runner disk with chunked Range requests (fresh token per chunk, backoff on
 * rate limits, resume from the bytes already written). Every clip is then cut locally: no repeated
 * ffmpeg/ffprobe HTTP seeks against Drive, which tripped per-file 403s after the first clips.
 */
async function downloadSet(id: string, dest: string, sizeHint: number | null): Promise<number> {
  let size = sizeHint || 0;
  if (!size) { const d: any = await json(`/social-hub-agent/drive/sets/${id}/direct`).catch(() => null); size = Number(d?.size || 0); }
  if (!size) throw new Error("Tamaño del set desconocido; no puedo descargarlo por partes.");
  const free = await statfs(path.dirname(dest)).then((f) => f.bavail * f.bsize).catch(() => Infinity);
  if (size + 1.5 * 2 ** 30 > free) throw new Error(`Sin disco: set ${(size / 2 ** 30).toFixed(1)} GB, libre ${(free / 2 ** 30).toFixed(1)} GB.`);
  const fh = await open(dest, "w");
  let written = 0;
  try {
    for (const [, b] of chunkRanges(size)) {
      for (let attempt = 0; ; attempt++) {
        const src = await setSource(id);
        const r = await fetch(src.url, { headers: { authorization: `Bearer ${src.token}`, range: `bytes=${written}-${b}` }, signal: AbortSignal.timeout(15 * 60_000) });
        if (r.status === 206 || (r.status === 200 && written === 0 && b === size - 1)) {
          try {
            for await (const part of r.body as any) { await fh.write(part, 0, part.length, written); written += part.length; }
          } catch (e: any) { console.warn(`  corte de red a ${written >> 20} MB: ${redactBearer(String(e?.message || e)).slice(0, 120)}`); }
          if (written >= b + 1) break;
          if (attempt >= 6) throw new Error(`Descarga incompleta en ${written} de ${size} bytes.`);
          await sleep(backoffMs(attempt)); continue;
        }
        const why = driveErrorReason(r.status, await r.text().catch(() => ""));
        if (!isRetryableDrive(r.status, why) || attempt >= 6) throw new Error(`Drive rechazó la descarga (bytes ${written}-${b}): ${why}`);
        const wait = backoffMs(attempt);
        console.warn(`  Drive ${why}; reintento en ${Math.round(wait / 1000)} s`);
        await sleep(wait);
      }
      console.log(`  descargado ${(written / 2 ** 30).toFixed(2)} / ${(size / 2 ** 30).toFixed(2)} GB`);
    }
  } finally { await fh.close(); }
  return written;
}

/** Uploads the downloaded set to the Drive sets folder through a hub-issued resumable session. Returns the Drive file id. */
async function uploadSetToDrive(file: string, name: string, youtubeVideoId: string): Promise<string> {
  const size = (await stat(file)).size;
  const session: any = await json("/social-hub-agent/drive/sets/upload-session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, size, youtubeVideoId }) });
  if (!/^https:\/\/www\.googleapis\.com\/upload\/drive\//.test(String(session?.uploadUrl || ""))) throw new Error("El hub no devolvió una sesión de subida de Drive.");
  const fh = await open(file, "r");
  try {
    for (const [a, b] of chunkRanges(size, 0, UPLOAD_CHUNK_BYTES)) {
      const buf = Buffer.alloc(b - a + 1);
      await fh.read(buf, 0, buf.length, a);
      for (let attempt = 0; ; attempt++) {
        let r: Response | null = null;
        try { r = await fetch(session.uploadUrl, { method: "PUT", headers: { "content-range": `bytes ${a}-${b}/${size}` }, body: buf, signal: AbortSignal.timeout(15 * 60_000) }); }
        catch (e: any) { console.warn(`  corte de red subiendo a Drive: ${String(e?.message || e).slice(0, 120)}`); }
        if (r && (r.status === 200 || r.status === 201)) { const done: any = await r.json().catch(() => null); if (done?.id) return String(done.id); throw new Error("Drive terminó la subida sin devolver el id."); }
        if (r && r.status === 308) break;
        const why = r ? driveErrorReason(r.status, await r.text().catch(() => "")) : "sin respuesta";
        if ((r && !isRetryableDrive(r.status, why)) || attempt >= 5) throw new Error(`Drive rechazó la subida (bytes ${a}-${b}): ${why}`);
        await sleep(backoffMs(attempt));
      }
    }
  } finally { await fh.close(); }
  throw new Error("La subida a Drive terminó sin confirmación.");
}

/** Recent videos of Black Room's own channel, from the public RSS feed (no key needed; entries of other channels are dropped). */
async function listChannelVideos(): Promise<YoutubeFeedVideo[]> {
  let lastErr = "";
  for (const url of blackRoomFeedUrls()) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!r.ok) { lastErr = `HTTP ${r.status}`; continue; }
      const videos = parseYoutubeFeed(await r.text());
      if (videos.length) return videos;
      lastErr = "feed sin videos del canal";
    } catch (e: any) { lastErr = String(e?.message || e).slice(0, 160); }
  }
  throw new Error(lastErr || "feed no disponible");
}
/** Optional Netscape cookie file for yt-dlp (base64 in BLACKROOM_YTDLP_COOKIES_B64), only needed if YouTube blocks the runner. Never logged. */
async function ytDlpAuthArgs(dir: string): Promise<string[]> {
  const b64 = (process.env.BLACKROOM_YTDLP_COOKIES_B64 || "").trim();
  if (!b64) return [];
  const file = path.join(dir, "yt-cookies.txt");
  await writeFile(file, Buffer.from(b64, "base64"), { mode: 0o600 });
  return ["--cookies", file];
}
class YoutubeIngestError extends Error { constructor(public reason: YoutubeReason, detail: string) { super(`${reason}: ${detail}`); } }
/** What `yt-dlp --list-formats` says for the video, for the log (ids/resolutions table and warnings; URLs redacted). */
async function listFormatsSummary(id: string, auth: string[]): Promise<string> {
  try { const r = await run("yt-dlp", [...auth, ...ytDlpListFormatsArgs(id)], { maxBuffer: 16_000_000, timeout: 3 * 60_000 }); return redactYtDlpOutput(`${r.stderr} ${r.stdout}`, 1500); }
  catch (e: any) { return redactYtDlpOutput(`${e?.stderr || ""} ${e?.stdout || ""} ${e?.message || e}`, 1500); }
}
const ytDlpError = async (e: any, id: string, auth: string[]) => {
  const text = `${e?.stderr || ""} ${e?.message || e}`;
  const reason = classifyYtDlpFailure(text);
  const extra = reason === "YOUTUBE_FORMAT_UNAVAILABLE" ? ` | --list-formats: ${await listFormatsSummary(id, auth)}` : "";
  return new YoutubeIngestError(reason, `${redactYtDlpOutput(String(e?.stderr || e?.message || e), 400)}${extra}`);
};
/** Verifies the video belongs to Black Room's channel and is a long set, then downloads it to `file`. */
async function downloadYoutubeSet(id: string, file: string, dir: string): Promise<{ title: string; duration: number }> {
  const auth = await ytDlpAuthArgs(dir);
  let meta: any;
  let metaWarnings = "";
  try { const r = await run("yt-dlp", [...auth, ...ytDlpMetaArgs(id)], { maxBuffer: 64_000_000 }); metaWarnings = redactYtDlpOutput(r.stderr, 900); meta = JSON.parse(r.stdout); }
  catch (e: any) { throw await ytDlpError(e, id, auth); }
  if (metaWarnings) console.log(`  yt-dlp avisos: ${metaWarnings}`);
  // No channel id at all means yt-dlp did not get the video details (not that the video is someone else's): do not blacklist it.
  if (!meta?.channel_id && classifyYtDlpFailure(metaWarnings) === "YOUTUBE_BLOCKED_RUNNER") {
    const stale = /cookies are no longer valid/i.test(metaWarnings);
    throw new YoutubeIngestError("YOUTUBE_BLOCKED_RUNNER", `${stale ? "las cookies de BLACKROOM_YTDLP_COOKIES_B64 ya no son válidas (YouTube las rotó): hay que exportarlas de nuevo desde una ventana privada y actualizar el secreto. " : ""}${metaWarnings.slice(-300)}`);
  }
  if (!meta?.channel_id) throw new YoutubeIngestError("YOUTUBE_FORMAT_UNAVAILABLE", `yt-dlp no devolvió los datos del video (sin channel_id; duración ${String(meta?.duration ?? "?")}; ids: ${ytDlpFormatSummary(meta).ids || "ninguno"}) | avisos: ${metaWarnings || "ninguno"} | --list-formats: ${await listFormatsSummary(id, auth)}`);
  if (!isOwnChannelVideo(meta)) throw new YoutubeIngestError("YOUTUBE_NOT_OWN_CHANNEL", `canal ${String(meta?.channel_id || "?")}`);
  const seconds = Number(meta?.duration || 0);
  if (!(seconds >= MIN_SET_SECONDS)) throw new YoutubeIngestError("YOUTUBE_TOO_SHORT", `${Math.round(seconds)} s`);
  const fmt = ytDlpFormatSummary(meta);
  console.log(`  formatos yt-dlp: ${fmt.video} video (máx ${fmt.maxHeight}p), ${fmt.audio} audio, ${fmt.images} imágenes`);
  if (!fmt.video || !fmt.audio) throw new YoutubeIngestError("YOUTUBE_FORMAT_UNAVAILABLE", `yt-dlp no encontró video+audio (ids: ${fmt.ids || "ninguno"}) | --list-formats: ${await listFormatsSummary(id, auth)}`);
  try { await run("yt-dlp", [...auth, ...ytDlpDownloadArgs(id, file)], { maxBuffer: 64_000_000, timeout: 50 * 60_000 }); }
  catch (e: any) { throw await ytDlpError(e, id, auth); }
  return { title: String(meta?.title || ""), duration: seconds };
}

async function energy(file: string): Promise<BlackRoomEnergySample[]> {
  const { stdout, stderr } = await run("ffmpeg", ["-nostdin", "-hide_banner", "-i", file, "-vn", "-af",
    "aresample=8000,asetnsamples=n=8000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-", "-f", "null", "-"],
    { maxBuffer: 256_000_000 });
  return parseBlackRoomEnergySamples(`${stdout}\n${stderr}`);
}
async function duration(file: string) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  return Number(stdout.trim());
}

interface Candidate { key: string; name: string; dj: string; size?: number | null; youtubeId?: string; /** set: Drive copy uploaded by the Mac bridge */ driveId?: string }
const note = (msg: string) => process.env.GITHUB_STEP_SUMMARY ? appendFile(process.env.GITHUB_STEP_SUMMARY, `${msg}\n\n`).catch(() => undefined) : Promise.resolve();

async function main() {
  if (TOKEN.length < 32) throw new Error("Falta SOCIAL_HUB_AGENT_TOKEN.");
  const control: ClipsControl | null = await json("/social-hub-agent/state/blackroom-bridge").catch((e: any) => { console.warn(`Sin controles de la oficina (uso valores por defecto): ${String(e?.message || e).slice(0, 160)}`); return null; });
  if (control?.clips?.paused) { const m = "Clips Black Room en pausa desde la oficina: no corto ni programo nada."; console.log(m); await note(m); return; }
  const plan = publishPlan(control);
  console.log(`Horario: días ${plan.days.join(",")} (0=domingo) a las ${plan.times.join(", ")} (Nueva York), ${plan.times.length} por día.`);
  const state: CloudState = (await json(`/social-hub-agent/state/${AGENT}`)) || { sets: {}, failures: {} };
  state.sets ||= {}; state.failures ||= {}; state.fails ||= {}; state.youtube ||= {};
  // Older records stored the whole filename as the DJ; normalise so the 15-day rule compares real names.
  for (const [k, s] of Object.entries(state.sets)) if (!k.startsWith("orphan:")) s.dj = (k.startsWith("yt:") ? youtubeDj(s.name) : parseSetDj(s.name)) || s.dj;
  const posts: any[] = await json(`/social-hub-agent/posts?agent=${AGENT}`);
  const byId = new Map(posts.map((p) => [p.id, p]));
  const adopted = adoptOrphanPosts(state, posts);
  if (adopted) { console.warn(`::warning::ORPHAN_POSTS ${adopted} clips programados sin registro de set; los cuento en el calendario y la regla de 15 días.`); await saveState(state); }

  // 1) Sets whose clips are all out (or cancelled): clean the hub's clip copies and trash the working copy the agent
  //    uploaded to Drive. A set Robert uploaded by hand stays unless BLACKROOM_CLOUD_TRASH_PROCESSED=true.
  const TRASH = trashProcessedEnabled();
  for (const [key, s] of Object.entries(state.sets)) {
    if (s.trashedAt || s.completedAt || !s.clips.length) continue;
    if (!s.clips.every((c) => CLIP_DONE_STATUSES.includes(byId.get(c.postId)?.status))) continue;
    const t = trashDecision(key, s, TRASH);
    console.log(`Set publicado completo: ${s.name} -> ${t.decision === "agent-copy" ? "borro mi copia de trabajo de Drive" : t.decision === "manual-master" ? "a la papelera de Drive (BLACKROOM_CLOUD_TRASH_PROCESSED=true)" : "el original se queda en Drive"}`);
    if (DRY) continue;
    let trashed = false;
    if (t.driveId) {
      try { await api(`/social-hub-agent/drive/sets/${t.driveId}/trash${t.decision === "agent-copy" ? "?agentOnly=1" : ""}`, { method: "POST" }); trashed = true; }
      catch (e: any) { console.warn(`::warning::DRIVE_TRASH_FAILED ${s.name}: ${String(e?.message || e).slice(0, 200)}. Reintento en la próxima corrida.`); continue; }
    }
    for (const c of s.clips) if (byId.get(c.postId)?.status === "published") await api("/social-hub-agent/media/cleanup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ postId: c.postId }) }).catch(() => undefined);
    if (trashed) s.trashedAt = new Date().toISOString(); else s.completedAt = new Date().toISOString();
    await saveState(state);
  }

  // 2) Networks: every Black Room account connected in the Social Hub.
  const accounts: HubAccount[] = await json("/social-hub-agent/accounts");
  const connected = blackRoomAccounts(accounts);
  const on = CLIP_NETWORKS.filter((n) => connected[n]);
  const off = missingNetworks(connected);
  const caps = networkCaps();
  const netLine = `Redes Black Room conectadas en el Social Hub: ${on.map((n) => `${n} (${connected[n]!.label || connected[n]!.accountId}, máx ${caps[n]}/día)`).join(", ") || "ninguna"}. Sin conectar: ${off.join(", ") || "ninguna"}.`;
  console.log(netLine);
  await note(netLine);
  if (off.length) console.log(`::warning::NETWORKS_NOT_CONNECTED ${off.join(",")}: conéctalas en /social-hub para que los clips salgan también ahí.`);
  if (!on.length) throw new Error("No hay ninguna cuenta de Black Room conectada en el Social Hub (facebook, instagram, tiktok, youtube).");

  // 3) Sets already in Drive (fallback source). A Drive problem must not stop the YouTube path.
  let sets: Array<{ id: string; name: string; size: number | null; createdTime?: string | null; agentUploaded?: boolean }> = [];
  try {
    const listRes = await api("/social-hub-agent/drive/sets");
    sets = JSON.parse(await listRes.text());
    console.log(`Drive: carpeta=${listRes.headers.get("x-drive-folder") || "(desconocida: el deploy es anterior a este cambio)"} cuenta=${listRes.headers.get("x-drive-account") || "?"}`);
  } catch (e: any) { console.warn(`::warning::DRIVE_LIST_FAILED ${String(e?.message || e).slice(0, 240)}`); }
  const agentCopies = new Set(Object.values(state.sets).map((s) => s.driveId).filter(Boolean) as string[]);
  // Working copies left behind by a run that died after uploading: nobody references them, so they go to the trash.
  const fromMac = macBridgeSets(sets as BridgeDriveFile[], state);
  const fromMacIds = new Set(fromMac.map((s) => s.id));
  for (const s of sets) if (s.agentUploaded && !agentCopies.has(s.id) && !fromMacIds.has(s.id) && (s as BridgeDriveFile).source !== "mac-bridge") {
    console.log(`Copia de trabajo huérfana en Drive: ${s.name}${DRY ? " (dry-run: no la toco)" : " -> papelera"}`);
    if (!DRY) await api(`/social-hub-agent/drive/sets/${s.id}/trash?agentOnly=1`, { method: "POST" }).catch((e: any) => console.warn(`  no pude borrarla: ${String(e?.message || e).slice(0, 160)}`));
  }
  const manual = sets.filter((s) => !s.agentUploaded && !agentCopies.has(s.id));
  const djOf = new Map(manual.map((s) => [s.id, parseSetDj(s.name)]));
  for (const s of manual) if (!state.sets[s.id] && !djOf.get(s.id)) console.warn(`::warning::No pude sacar el nombre del DJ de "${s.name}"; no lo publico. Renombra el archivo en Drive.`);
  const driveFresh: Candidate[] = manual.filter((s) => !state.sets[s.id] && djOf.get(s.id) && (state.fails![s.id] || 0) < 2).map((s) => ({ key: s.id, name: s.name, dj: djOf.get(s.id)!, size: s.size }));

  // 4) New long videos on Black Room's own YouTube channel, skipping every id already clipped.
  let ytFresh: Candidate[] = [];
  let ytOutcome: { reason: YoutubeReason | "OK" | "NO_NEW_VIDEOS"; detail?: string } = { reason: "NO_NEW_VIDEOS" };
  // 4a) Sets the Mac bridge already put in Drive (YouTube blocks the runners; the Mac downloads on Robert's connection).
  const driveKnown = [
    ...manual.map((m) => ({ dj: djOf.get(m.id) || "", at: m.createdTime ?? null })),
    ...Object.entries(state.sets).filter(([k]) => !k.startsWith("yt:")).map(([, r]) => ({ dj: r.dj, at: r.processedAt || null })),
  ].filter((d) => d.dj);
  const macTitle = (name: string) => name.replace(/\s*\[yt-[A-Za-z0-9_-]{11}\]/, "").replace(/\.mp4$/i, "");
  const macSel = selectYoutubeCandidates(fromMac.map((f) => ({ id: f.youtubeVideoId!, title: macTitle(f.name), publishedAt: f.youtubePublishedAt || f.createdTime || "", file: f })), state.youtube!, youtubeDj, driveKnown);
  for (const sk of macSel.skipped) {
    const f = fromMac.find((x) => x.youtubeVideoId === sk.id)!;
    console.log(`  Mac ${sk.id} "${sk.title}": ${sk.reason}${DRY ? "" : " -> no se clipea; borro la copia del Mac"}`);
    if (DRY) continue;
    state.youtube![sk.id] = { title: sk.title, dj: youtubeDj(sk.title), processedAt: new Date().toISOString(), skipped: sk.reason };
    await api(`/social-hub-agent/drive/sets/${f.id}/trash?agentOnly=1`, { method: "POST" }).catch(() => undefined);
    await saveState(state);
  }
  const macFresh: Candidate[] = macSel.candidates.filter((v) => (state.fails![ytKey(v.id)] || 0) < 2)
    .map((v) => ({ key: ytKey(v.id), name: v.title, dj: v.dj, youtubeId: v.id, driveId: v.file.id, size: v.file.size }));
  if (fromMac.length) console.log(`Puente del Mac: ${fromMac.length} sets en Drive sin clipear, ${macFresh.length} listos.`);
  const macActive = macBridgeActive(control);
  if (macActive) console.log("Puente del Mac activo: el runner no baja de YouTube (lo hace el Mac).");
  if (process.env.BLACKROOM_CLOUD_YOUTUBE !== "false" && !macActive) {
    try {
      const videos = await listChannelVideos();
      // A set already in Drive by hand (or clipped from Drive before) is the same set: do not clip it again from YouTube.
      const driveSets = [
        ...manual.map((m) => ({ dj: djOf.get(m.id) || "", at: m.createdTime ?? null })),
        ...Object.entries(state.sets).filter(([k]) => !k.startsWith("yt:")).map(([, r]) => ({ dj: r.dj, at: r.processedAt || null })),
      ].filter((d) => d.dj);
      const sel = selectYoutubeCandidates(videos, state.youtube!, youtubeDj, driveSets);
      for (const sk of sel.skipped) console.log(`  YouTube ${sk.id} "${sk.title}": ${sk.reason}`);
      ytFresh = sel.candidates.filter((v) => (state.fails![ytKey(v.id)] || 0) < 2).map((v) => ({ key: ytKey(v.id), name: v.title, dj: v.dj, youtubeId: v.id }));
      console.log(`YouTube ${BLACKROOM_YT_HANDLE} (${BLACKROOM_YT_CHANNEL_ID}): ${videos.length} videos recientes, ${ytFresh.length} sin procesar.`);
    } catch (e: any) {
      ytOutcome = { reason: "YOUTUBE_FEED_UNAVAILABLE", detail: String(e?.message || e).slice(0, 200) };
      console.warn(`::warning::YOUTUBE_FEED_UNAVAILABLE ${ytOutcome.detail}. Sigo con los sets que ya están en Drive.`);
    }
  }
  const queue: Candidate[] = [...macFresh, ...ytFresh, ...driveFresh];
  console.log(`${manual.length} sets en Drive, ${driveFresh.length} sin procesar; ${ytFresh.length} candidatos de YouTube.`);

  let processed = 0;
  const maxSets = DRY ? 1 : MAX_SETS_PER_RUN; // a dry run renders one set, enough to prove the path
  const tally: RunTally = { attempted: 0, ok: 0, failed: 0, quota: false };
  const drop = (c: Candidate) => { const k = queue.indexOf(c); if (k >= 0) queue.splice(k, 1); };
  for (let i = 1; i <= DAYS_AHEAD && processed < maxSets && !tally.quota; i++) {
    const day = addDays(todayEt(), i);
    if (!isPublishDay(plan, day)) { console.log(`${day}: no es día de publicación en el horario de la oficina.`); continue; }
    while (clipsOnDay(state, day) < plan.times.length && processed < maxSets && !tally.quota) {
      const pick = queue.find((c) => !state.sets[c.key] && planSetDays(state, c.dj, day, CLIPS_PER_SET, plan));
      if (!pick) { console.log(`${day}: no queda DJ disponible fuera de los 15 días; hace falta un set nuevo en YouTube o en Drive.`); break; }
      const days = planSetDays(state, pick.dj, day, CLIPS_PER_SET, plan)!;
      processed++; tally.attempted++;
      try {
        const rec = await processSet(pick, days, connected, caps, state, plan);
        state.sets[pick.key] = rec;
        if (pick.youtubeId) {
          state.youtube![pick.youtubeId] = { title: pick.name, dj: pick.dj, processedAt: rec.processedAt, ...(rec.driveId ? { driveId: rec.driveId } : {}) };
          ytOutcome = { reason: "OK", detail: pick.youtubeId };
          state.lastYoutube = { at: new Date().toISOString(), ...ytOutcome };
        }
        tally.ok++;
        await saveState(state);
      } catch (e: any) {
        const msg = String(e?.message || e);
        drop(pick);
        if (e instanceof YoutubeIngestError && e.reason !== "YOUTUBE_DOWNLOAD_FAILED") {
          // Not a failed set: YouTube did not hand over the video. Record why and move on to the next source.
          processed--; tally.attempted--;
          ytOutcome = { reason: e.reason, detail: msg.slice(0, 300) };
          state.lastYoutube = { at: new Date().toISOString(), ...ytOutcome };
          if (stopsYoutubeForRun(e.reason)) {
            for (const c of queue.filter((q) => q.youtubeId)) drop(c);
            console.warn(`::warning::${e.reason}: ${isRunnerBlock(e.reason) ? "YouTube no dejó bajar" : "yt-dlp no encontró formatos descargables de"} "${pick.name}" desde el runner (${msg.slice(0, 200)}). Sigo con los sets que ya están en Drive.`);
            if (!isRunnerBlock(e.reason)) console.log(`  detalle ${e.reason}: ${msg.slice(0, 2200)}`);
          } else if (e.reason === "YOUTUBE_TOO_SHORT" || e.reason === "YOUTUBE_NOT_OWN_CHANNEL") {
            state.youtube![pick.youtubeId!] = { title: pick.name, dj: pick.dj, processedAt: new Date().toISOString(), skipped: e.reason };
            console.log(`  YouTube ${pick.youtubeId} "${pick.name}": ${msg} (no se vuelve a intentar)`);
          } else {
            state.fails![pick.key] = (state.fails![pick.key] || 0) + 1;
            console.warn(`  YouTube ${pick.youtubeId} "${pick.name}": ${msg}`);
          }
          await saveState(state);
          continue;
        }
        if (isDownloadQuotaError(msg)) {
          // Not the set's fault: do not count it against the set, and stop so the rest of the quota is not burned.
          tally.quota = true;
          console.warn(`Cuota de descarga de Drive agotada en ${pick.name}; paro la corrida.`);
          break;
        }
        tally.failed++;
        state.fails![pick.key] = (state.fails![pick.key] || 0) + 1;
        console.error(`Falló ${pick.name}: ${msg}`);
        await saveState(state);
      }
    }
  }
  const outcome = runOutcome(tally);
  const line = `Black Room cloud clips${DRY ? " (dry-run)" : ""}: ${tally.ok} sets listos, ${tally.failed} fallidos de ${tally.attempted} intentados${tally.quota ? ", cuota de Drive agotada" : ""}. YouTube: ${ytOutcome.reason}${ytOutcome.detail ? ` (${ytOutcome.detail})` : ""}.`;
  console.log(line);
  if (outcome.warning) console.log(`::${outcome.exitCode ? "error" : "warning"}::${outcome.warning}`);
  await note(`${line}\n\n${outcome.warning || "Sin avisos."}`);
  if (outcome.exitCode) process.exitCode = 1;
}

async function processSet(set: Candidate, days: string[], connected: ReturnType<typeof blackRoomAccounts>, caps: ReturnType<typeof networkCaps>, state: CloudState, plan: PublishPlan): Promise<SetRecord> {
  const dj = set.dj;
  const dir = await mkdtemp(path.join(os.tmpdir(), "brset-"));
  let driveId: string | undefined;
  const clips: ClipRecord[] = [];
  try {
    const file = path.join(dir, "set.mp4");
    if (set.driveId) {
      console.log(`Set del puente del Mac: ${set.name} (${dj}) ${youtubeWatchUrl(set.youtubeId!)}`);
      await downloadSet(set.driveId, file, set.size ?? null);
      driveId = set.driveId;
    } else if (set.youtubeId) {
      console.log(`Bajando de YouTube ${BLACKROOM_YT_HANDLE}: ${set.name} (${dj}) ${youtubeWatchUrl(set.youtubeId)}`);
      const meta = await downloadYoutubeSet(set.youtubeId, file, dir);
      console.log(`  bajado: ${Math.round(meta.duration / 60)} min, ${((await stat(file)).size / 2 ** 30).toFixed(2)} GB`);
      if (DRY) console.log("  dry-run: no subo la copia de trabajo a Drive.");
      else {
        // The copy in Drive is a working copy; if Drive refuses it the clips are still cut from the runner disk.
        try { driveId = await uploadSetToDrive(file, `${set.name} [yt-${set.youtubeId}].mp4`, set.youtubeId); console.log(`  copia de trabajo en Drive: ${driveId}`); }
        catch (e: any) { console.warn(`::warning::DRIVE_UPLOAD_SKIPPED ${String(e?.message || e).slice(0, 240)}. Corto los clips desde el runner sin copia en Drive.`); }
      }
    } else {
      console.log(`Descargando ${set.name} (${dj}) al disco del runner…`);
      await downloadSet(set.key, file, set.size ?? null);
    }
    const total = await duration(file);
    if (!(total > 0)) throw new Error("ffprobe no pudo leer la duración del set descargado.");
    const offsets = pickDrops(await energy(file), total, days.length);
    if (!offsets.length) throw new Error("No encontré drops en el audio.");
    const setUrl = set.youtubeId ? youtubeWatchUrl(set.youtubeId) : undefined;
    for (let k = 0; k < offsets.length; k++) {
      const day = days[k];
      const targets = clipTargets(connected, dj, networkUseOnDay(state, day), caps, setUrl);
      if (!targets.length) { console.log(`  clip ${k + 1}: ${day} ya tiene el máximo en todas las redes; no lo corto.`); continue; }
      const dur = DURATIONS[k % DURATIONS.length];
      const out = path.join(dir, `clip-${k}.mp4`);
      await run("ffmpeg", cloudRenderArgs(buildBlackRoomRenderArgs(file, out, { format: "vertical", durationSeconds: dur }, offsets[k], "libx264")), { maxBuffer: 64_000_000 });
      const bytes = (await stat(out)).size;
      if (bytes > CLIP_MAX_BYTES) throw new Error(`Clip ${k + 1} pesa ${(bytes / 2 ** 20).toFixed(1)} MB; el hub acepta hasta ${CLIP_MAX_BYTES / 2 ** 20} MB.`);
      if (bytes < 50_000) throw new Error(`Clip ${k + 1} vacío o roto (${bytes} bytes).`);
      const slot = plan.times[clipsOnDay(state, day) % plan.times.length];
      const publishAt = zonedToIso(`${day}T${slot}:00`, TZ);
      const networks = targets.map((t) => t.network);
      console.log(`  clip ${k + 1}: ${dur}s desde ${offsets[k]}s -> ${publishAt} en ${networks.join(", ")} (${(bytes / 2 ** 20).toFixed(1)} MB)`);
      if (DRY) { clips.push({ postId: `dry-${k}`, publishAt, day, duration: dur, offset: offsets[k], networks }); continue; }
      const up = await json("/social-hub-agent/media", { method: "POST", headers: { "content-type": "video/mp4", "x-filename": encodeURIComponent(`${dj}-${k}.mp4`) }, body: await readFile(out) });
      const post = await json("/social-hub-agent/posts", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ agent: AGENT, brand: "blackroom", caption: `${dj} en Black Room 🔊\n#blackroom #dj #techno #housemusic`, mediaKind: "video", mediaUrls: [up.url], targets, publishAt }),
      });
      clips.push({ postId: post.id, publishAt, day, duration: dur, offset: offsets[k], networks });
    }
    if (!clips.length) throw new Error("Ningún día tenía cupo en ninguna red para este set.");
    return { name: set.name, dj, processedAt: new Date().toISOString(), clips, ...(set.youtubeId ? { youtubeId: set.youtubeId } : {}), ...(driveId ? { driveId, agentUploaded: true } : {}) };
  } catch (e) {
    // Some clips are already scheduled in the hub: keep them on record (no duplicates next run) and stop this set.
    if (clips.length && !DRY) {
      console.warn(`::warning::Set ${set.name}: ${clips.length} clips ya programados, el resto falló: ${String((e as any)?.message || e).slice(0, 200)}`);
      return { name: set.name, dj, processedAt: new Date().toISOString(), clips, ...(set.youtubeId ? { youtubeId: set.youtubeId } : {}), ...(driveId ? { driveId, agentUploaded: true } : {}) };
    }
    // Do not leave a working copy behind for a set that produced nothing.
    // A Mac bridge copy stays for the next run (two failures at most, then Robert sees it in the office).
    if (driveId && !set.driveId && !DRY) await api(`/social-hub-agent/drive/sets/${driveId}/trash?agentOnly=1`, { method: "POST" }).catch(() => undefined);
    throw e;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

if (process.argv[1]?.endsWith("blackroom-cloud-clips.ts")) main().catch((e) => { console.error(e?.message || e); process.exit(1); });
