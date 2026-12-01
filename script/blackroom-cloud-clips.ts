// Black Room cloud clip agent (GitHub Actions, $0 AI).
// Drive "Black Room - Sets para clips" -> find the drops -> render vertical 15/30/60 s clips with ffmpeg ->
// upload to the Social Hub and schedule them on Facebook (Black Room). TikTok stays on Metricool until the app is approved.
// Rules: 3-5 clips per day, the same DJ never within 15 days, several clips per set on different days
// (16 days apart). Once every clip of a set is published, the set goes to Drive trash (recoverable 30 days).
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { buildBlackRoomRenderArgs, extractBlackRoomDj, parseBlackRoomEnergySamples, type BlackRoomEnergySample } from "../server/blackroom-deterministic-editor";
import { zonedToIso } from "../server/social-hub/metricool-calendar";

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
const MAX_SETS_PER_RUN = Number(process.env.BLACKROOM_CLOUD_MAX_SETS_PER_RUN || 6);
const DRY = process.env.BLACKROOM_CLOUD_DRY_RUN === "true";
export const COOLDOWN_DAYS = 15;
export const SET_SPACING_DAYS = 16;
export const SLOT_HOURS = ["12:00", "15:00", "18:00", "21:00", "10:00"];
// Mostly 20-60 s; one 15 s learning test per set.
export const DURATIONS = [30, 60, 15, 45];

export interface ClipRecord { postId: string; publishAt: string; day: string; duration: number; offset: number }
export interface SetRecord { name: string; dj: string; processedAt: string; clips: ClipRecord[]; trashedAt?: string }
export interface CloudState { sets: Record<string, SetRecord>; failures: Record<string, number> }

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

/** Days a new set's clips would land on, or null if the DJ would repeat inside the cooldown. */
export function planSetDays(state: CloudState, dj: string, firstDay: string, count = CLIPS_PER_SET): string[] | null {
  const days = Array.from({ length: count }, (_, i) => addDays(firstDay, i * SET_SPACING_DAYS));
  return days.every((d) => !djsOnCooldown(state, d).has(dj.toLowerCase())) ? days : null;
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

async function energy(src: SetSource): Promise<BlackRoomEnergySample[]> {
  const { stdout, stderr } = await run("ffmpeg", ["-nostdin", "-hide_banner", ...httpInputArgs(src.url, src.token), "-vn", "-af",
    "aresample=8000,asetnsamples=n=8000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-", "-f", "null", "-"],
    { maxBuffer: 256_000_000 });
  return parseBlackRoomEnergySamples(`${stdout}\n${stderr}`);
}
async function duration(src: SetSource) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-headers", `Authorization: Bearer ${src.token}\r\n`, "-show_entries", "format=duration", "-of", "csv=p=0", src.url]);
  return Number(stdout.trim());
}

async function main() {
  if (TOKEN.length < 32) throw new Error("Falta SOCIAL_HUB_AGENT_TOKEN.");
  const state: CloudState = (await json(`/social-hub-agent/state/${AGENT}`)) || { sets: {}, failures: {} };
  state.sets ||= {}; state.failures ||= {};
  const posts: any[] = await json(`/social-hub-agent/posts?agent=${AGENT}`);
  const byId = new Map(posts.map((p) => [p.id, p]));

  // 1) Sets whose clips are all published (or cancelled) -> Drive trash.
  for (const [id, s] of Object.entries(state.sets)) {
    if (s.trashedAt || !s.clips.length) continue;
    const done = s.clips.every((c) => ["published", "cancelled"].includes(byId.get(c.postId)?.status));
    if (!done) continue;
    console.log(`Set publicado completo, a la papelera de Drive: ${s.name}`);
    if (!DRY) {
      await api(`/social-hub-agent/drive/sets/${id}/trash`, { method: "POST" });
      for (const c of s.clips) if (byId.get(c.postId)?.status === "published") await api("/social-hub-agent/media/cleanup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ postId: c.postId }) }).catch(() => undefined);
      s.trashedAt = new Date().toISOString(); await saveState(state);
    }
  }

  // 2) Fill the next days.
  const accounts: any[] = await json("/social-hub-agent/accounts");
  const fb = accounts.find((a) => a.network === "facebook" && /black\s*room/i.test(a.label || ""));
  if (!fb) throw new Error("No hay cuenta de Facebook Black Room conectada en el Social Hub.");
  const listRes = await api("/social-hub-agent/drive/sets");
  const sets: Array<{ id: string; name: string; size: number | null }> = JSON.parse(await listRes.text());
  console.log(`Drive: carpeta=${listRes.headers.get("x-drive-folder") || "(desconocida: el deploy es anterior a este cambio)"} cuenta=${listRes.headers.get("x-drive-account") || "?"}`);
  const fresh = sets.filter((s) => !state.sets[s.id] && (state.failures[s.id] || 0) < 2);
  console.log(`${sets.length} sets en Drive, ${fresh.length} sin procesar. Cuenta FB: ${fb.label}`);

  let processed = 0;
  for (let i = 1; i <= DAYS_AHEAD && processed < MAX_SETS_PER_RUN; i++) {
    const day = addDays(todayEt(), i);
    while (clipsOnDay(state, day) < PER_DAY && processed < MAX_SETS_PER_RUN) {
      const pick = fresh.find((s) => !state.sets[s.id] && planSetDays(state, extractBlackRoomDj(s.name), day));
      if (!pick) { console.log(`${day}: no queda DJ disponible fuera de los 15 días; sube más sets a Drive.`); break; }
      const dj = extractBlackRoomDj(pick.name);
      const days = planSetDays(state, dj, day)!;
      processed++;
      try {
        state.sets[pick.id] = await processSet(pick, dj, days, fb, state);
        await saveState(state);
      } catch (e: any) {
        state.failures[pick.id] = (state.failures[pick.id] || 0) + 1;
        console.error(`Falló ${pick.name}: ${e?.message || e}`);
        await saveState(state);
        fresh.splice(fresh.indexOf(pick), 1);
      }
    }
  }
  console.log("Listo.");
}

async function processSet(set: { id: string; name: string }, dj: string, days: string[], fb: any, state: CloudState): Promise<SetRecord> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "brset-"));
  try {
    // Read over HTTP: audio pass streams once, each clip seeks with Range. Nothing big touches the runner disk.
    const first = await setSource(set.id);
    console.log(`Analizando por streaming ${set.name} (${dj}) vía ${first.direct ? "Drive directo" : "proxy Social Hub"}…`);
    const total = await duration(first);
    const offsets = pickDrops(await energy(await setSource(set.id)), total, days.length);
    if (!offsets.length) throw new Error("No encontré drops en el audio.");
    const clips: ClipRecord[] = [];
    for (let k = 0; k < offsets.length; k++) {
      const dur = DURATIONS[k % DURATIONS.length];
      const out = path.join(dir, `clip-${k}.mp4`);
      const src = await setSource(set.id);
      await run("ffmpeg", withHttpInput(buildBlackRoomRenderArgs(src.url, out, { format: "vertical", durationSeconds: dur }, offsets[k], "libx264"), src.url, src.token), { maxBuffer: 64_000_000 });
      const day = days[k];
      const slot = SLOT_HOURS[clipsOnDay(state, day) % SLOT_HOURS.length];
      const publishAt = zonedToIso(`${day}T${slot}:00`, TZ);
      console.log(`  clip ${k + 1}: ${dur}s desde ${offsets[k]}s -> ${publishAt} (${(await stat(out)).size >> 20} MB)`);
      if (DRY) { clips.push({ postId: `dry-${k}`, publishAt, day, duration: dur, offset: offsets[k] }); continue; }
      const up = await json("/social-hub-agent/media", { method: "POST", headers: { "content-type": "video/mp4", "x-filename": encodeURIComponent(`${dj}-${k}.mp4`) }, body: await readFile(out) });
      const post = await json("/social-hub-agent/posts", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ agent: AGENT, brand: "blackroom", caption: `${dj} en Black Room 🔊\n#blackroom #dj #techno #housemusic`, mediaKind: "video", mediaUrls: [up.url], targets: [{ network: "facebook", accountId: fb.accountId }], publishAt }),
      });
      clips.push({ postId: post.id, publishAt, day, duration: dur, offset: offsets[k] });
    }
    return { name: set.name, dj, processedAt: new Date().toISOString(), clips };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

if (process.argv[1]?.endsWith("blackroom-cloud-clips.ts")) main().catch((e) => { console.error(e?.message || e); process.exit(1); });
