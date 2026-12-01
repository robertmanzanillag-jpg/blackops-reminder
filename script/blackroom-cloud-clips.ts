// Black Room cloud clip agent (GitHub Actions, $0 AI).
// Drive "Black Room - Sets para clips" -> find the drops -> render vertical 15/30/60 s clips with ffmpeg ->
// upload to the Social Hub and schedule them on Facebook (Black Room). TikTok stays on Metricool until the app is approved.
// Rules: 3-5 clips per day, the same DJ never within 15 days, several clips per set on different days
// (16 days apart). Master sets stay in Drive: a processed set is only marked in the hub state.
// Drive trash (recoverable 30 days) happens only with BLACKROOM_CLOUD_TRASH_PROCESSED=true.
import { execFile } from "node:child_process";
import { appendFile, open, mkdtemp, readFile, rm, stat, statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { buildBlackRoomRenderArgs, parseBlackRoomEnergySamples, type BlackRoomEnergySample } from "../server/blackroom-deterministic-editor";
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
const MAX_SETS_PER_RUN = Number(process.env.BLACKROOM_CLOUD_MAX_SETS_PER_RUN || 2);
const DRY = process.env.BLACKROOM_CLOUD_DRY_RUN === "true";
/** Robert's 5-9 GB masters are never trashed unless this is explicitly "true". */
export const trashProcessedEnabled = (env: Record<string, string | undefined> = process.env) => env.BLACKROOM_CLOUD_TRASH_PROCESSED === "true";
export const COOLDOWN_DAYS = 15;
export const SET_SPACING_DAYS = 16;
export const SLOT_HOURS = ["12:00", "15:00", "18:00", "21:00", "10:00"];
// Mostly 20-60 s; one 15 s learning test per set.
export const DURATIONS = [30, 60, 15, 45];

export interface ClipRecord { postId: string; publishAt: string; day: string; duration: number; offset: number }
export interface SetRecord { name: string; dj: string; processedAt: string; clips: ClipRecord[]; trashedAt?: string; completedAt?: string }
/** `fails` counts real per-set failures. Legacy `failures` also counted Drive quota errors, so it is no longer read. */
export interface CloudState { sets: Record<string, SetRecord>; failures: Record<string, number>; fails?: Record<string, number> }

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

async function main() {
  if (TOKEN.length < 32) throw new Error("Falta SOCIAL_HUB_AGENT_TOKEN.");
  const state: CloudState = (await json(`/social-hub-agent/state/${AGENT}`)) || { sets: {}, failures: {} };
  state.sets ||= {}; state.failures ||= {}; state.fails ||= {};
  // Older records stored the whole filename as the DJ; normalise so the 15-day rule compares real names.
  for (const s of Object.values(state.sets)) s.dj = parseSetDj(s.name) || s.dj;
  const posts: any[] = await json(`/social-hub-agent/posts?agent=${AGENT}`);
  const byId = new Map(posts.map((p) => [p.id, p]));

  // 1) Sets whose clips are all published (or cancelled): clean the hub's clip copies. The master stays in Drive
  //    (marked processed in the hub state) unless BLACKROOM_CLOUD_TRASH_PROCESSED=true.
  const TRASH = trashProcessedEnabled();
  for (const [id, s] of Object.entries(state.sets)) {
    if (s.trashedAt || s.completedAt || !s.clips.length) continue;
    const done = s.clips.every((c) => ["published", "cancelled"].includes(byId.get(c.postId)?.status));
    if (!done) continue;
    console.log(TRASH ? `Set publicado completo, a la papelera de Drive: ${s.name}` : `Set publicado completo (el original se queda en Drive): ${s.name}`);
    if (!DRY) {
      if (TRASH) await api(`/social-hub-agent/drive/sets/${id}/trash`, { method: "POST" });
      for (const c of s.clips) if (byId.get(c.postId)?.status === "published") await api("/social-hub-agent/media/cleanup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ postId: c.postId }) }).catch(() => undefined);
      if (TRASH) s.trashedAt = new Date().toISOString(); else s.completedAt = new Date().toISOString();
      await saveState(state);
    }
  }

  // 2) Fill the next days.
  const accounts: any[] = await json("/social-hub-agent/accounts");
  const fb = accounts.find((a) => a.network === "facebook" && /black\s*room/i.test(a.label || ""));
  if (!fb) throw new Error("No hay cuenta de Facebook Black Room conectada en el Social Hub.");
  const listRes = await api("/social-hub-agent/drive/sets");
  const sets: Array<{ id: string; name: string; size: number | null }> = JSON.parse(await listRes.text());
  console.log(`Drive: carpeta=${listRes.headers.get("x-drive-folder") || "(desconocida: el deploy es anterior a este cambio)"} cuenta=${listRes.headers.get("x-drive-account") || "?"}`);
  const djOf = new Map(sets.map((s) => [s.id, parseSetDj(s.name)]));
  for (const s of sets) if (!state.sets[s.id] && !djOf.get(s.id)) console.warn(`::warning::No pude sacar el nombre del DJ de "${s.name}"; no lo publico. Renombra el archivo en Drive.`);
  const fresh = sets.filter((s) => !state.sets[s.id] && djOf.get(s.id) && (state.fails![s.id] || 0) < 2);
  console.log(`${sets.length} sets en Drive, ${fresh.length} sin procesar. Cuenta FB: ${fb.label}`);

  let processed = 0;
  const tally: RunTally = { attempted: 0, ok: 0, failed: 0, quota: false };
  for (let i = 1; i <= DAYS_AHEAD && processed < MAX_SETS_PER_RUN && !tally.quota; i++) {
    const day = addDays(todayEt(), i);
    while (clipsOnDay(state, day) < PER_DAY && processed < MAX_SETS_PER_RUN && !tally.quota) {
      const pick = fresh.find((s) => !state.sets[s.id] && planSetDays(state, djOf.get(s.id)!, day));
      if (!pick) { console.log(`${day}: no queda DJ disponible fuera de los 15 días; sube más sets a Drive.`); break; }
      const dj = djOf.get(pick.id)!;
      const days = planSetDays(state, dj, day)!;
      processed++; tally.attempted++;
      try {
        state.sets[pick.id] = await processSet(pick, dj, days, fb, state);
        tally.ok++;
        await saveState(state);
      } catch (e: any) {
        const msg = String(e?.message || e);
        if (isDownloadQuotaError(msg)) {
          // Not the set's fault: do not count it against the set, and stop so the rest of the quota is not burned.
          tally.quota = true;
          console.warn(`Cuota de descarga de Drive agotada en ${pick.name}; paro la corrida.`);
          break;
        }
        tally.failed++;
        state.fails![pick.id] = (state.fails![pick.id] || 0) + 1;
        console.error(`Falló ${pick.name}: ${msg}`);
        await saveState(state);
        fresh.splice(fresh.indexOf(pick), 1);
      }
    }
  }
  const outcome = runOutcome(tally);
  const line = `Black Room cloud clips: ${tally.ok} sets listos, ${tally.failed} fallidos de ${tally.attempted} intentados${tally.quota ? ", cuota de Drive agotada" : ""}.`;
  console.log(line);
  if (outcome.warning) console.log(`::${outcome.exitCode ? "error" : "warning"}::${outcome.warning}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n${outcome.warning || "Sin avisos."}\n`).catch(() => undefined);
  if (outcome.exitCode) process.exitCode = 1;
}

async function processSet(set: { id: string; name: string; size?: number | null }, dj: string, days: string[], fb: any, state: CloudState): Promise<SetRecord> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "brset-"));
  try {
    const file = path.join(dir, "set.mp4");
    console.log(`Descargando ${set.name} (${dj}) al disco del runner…`);
    await downloadSet(set.id, file, set.size ?? null);
    const total = await duration(file);
    if (!(total > 0)) throw new Error("ffprobe no pudo leer la duración del set descargado.");
    const offsets = pickDrops(await energy(file), total, days.length);
    if (!offsets.length) throw new Error("No encontré drops en el audio.");
    const clips: ClipRecord[] = [];
    for (let k = 0; k < offsets.length; k++) {
      const dur = DURATIONS[k % DURATIONS.length];
      const out = path.join(dir, `clip-${k}.mp4`);
      await run("ffmpeg", buildBlackRoomRenderArgs(file, out, { format: "vertical", durationSeconds: dur }, offsets[k], "libx264"), { maxBuffer: 64_000_000 });
      const bytes = (await stat(out)).size;
      if (bytes < 50_000) throw new Error(`Clip ${k + 1} vacío o roto (${bytes} bytes).`);
      const day = days[k];
      const slot = SLOT_HOURS[clipsOnDay(state, day) % SLOT_HOURS.length];
      const publishAt = zonedToIso(`${day}T${slot}:00`, TZ);
      console.log(`  clip ${k + 1}: ${dur}s desde ${offsets[k]}s -> ${publishAt} (${(bytes / 2 ** 20).toFixed(1)} MB)`);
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
