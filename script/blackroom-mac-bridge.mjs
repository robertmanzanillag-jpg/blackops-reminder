// Black Room Mac bridge worker. Runs on Robert's Mac (launchd agent com.blackroom.mac-bridge), no npm dependencies.
// It downloads new long videos of Black Room's OWN channel (@blackroom_us) with yt-dlp using his normal browser session
// (--cookies-from-browser), uploads each to the Drive sets folder through a hub-issued resumable session and marks it
// done in the Social Hub. The cloud clips run (GitHub Actions) then cuts and schedules the clips.
// - Never re-downloads a processed video id (the hub sends the full list on every heartbeat).
// - Pause from the office, logout or shutdown: yt-dlp is stopped, its .part file stays, and the job resumes where it
//   left off (yt-dlp --continue + Drive resumable offset) on Start or when the Mac comes back.
// - Never prints cookies, tokens or signed URLs.
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile, open } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VERSION = "1.0.0";
export const CHANNEL_ID = "UCi__qHBfHLlYg0fu86BUA8g";
export const MIN_SET_SECONDS = 15 * 60;
export const YT_ID = /^[A-Za-z0-9_-]{11}$/;
export const UPLOAD_CHUNK = 32 * 1024 * 1024; // multiple of 256 KiB (Drive resumable rule)
export const HEARTBEAT_MS = 30_000;

// ---------- pure helpers (tested) ----------
export function feedUrls(channelId = CHANNEL_ID) {
  return [`https://www.youtube.com/feeds/videos.xml?playlist_id=UULF${channelId.slice(2)}`, `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`];
}
const xmlText = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
/** Entries of the channel's Atom feed; entries of any other channel are dropped. */
export function parseFeed(xml, channelId = CHANNEL_ID) {
  const out = [];
  for (const m of String(xml || "").matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const id = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(e)?.[1]?.trim() || "";
    const ch = /<yt:channelId>([^<]+)<\/yt:channelId>/.exec(e)?.[1]?.trim() || "";
    if (!YT_ID.test(id) || ch !== channelId || out.some((v) => v.id === id)) continue;
    out.push({ id, title: xmlText(/<title>([\s\S]*?)<\/title>/.exec(e)?.[1]), publishedAt: /<published>([^<]+)<\/published>/.exec(e)?.[1]?.trim() || "" });
  }
  return out;
}
/** Oldest first, so sets go out in the order they were published; processed and locally skipped ids never come back. */
export function pickQueue(videos, processed, localSkip = {}) {
  const done = new Set(processed || []);
  return videos.filter((v) => !done.has(v.id) && !localSkip[v.id]).sort((a, b) => Date.parse(a.publishedAt || 0) - Date.parse(b.publishedAt || 0));
}
export const BROWSERS = ["chrome", "safari", "brave", "edge", "firefox", "chromium"];
export function cookieArgs(browser) {
  const b = String(browser || "chrome").toLowerCase();
  if (!BROWSERS.includes(b)) throw new Error(`Navegador no soportado: ${b}`);
  return ["--cookies-from-browser", b];
}
const COMMON = ["--ignore-config", "--no-playlist", "--js-runtimes", "deno", "--js-runtimes", "node", "--socket-timeout", "30", "--retries", "10", "--no-progress"];
export const watchUrl = (id) => `https://www.youtube.com/watch?v=${id}`;
export function metaArgs(id, browser) {
  if (!YT_ID.test(id)) throw new Error("ID de YouTube inválido.");
  return [...COMMON, ...cookieArgs(browser), "--skip-download", "--ignore-no-formats-error", "--dump-json", watchUrl(id)];
}
/** Resumable: --continue keeps the .part file between runs (no --force-overwrites). Output is <dir>/<id>.mp4. */
export function downloadArgs(id, dir, browser) {
  if (!YT_ID.test(id)) throw new Error("ID de YouTube inválido.");
  return [...COMMON, ...cookieArgs(browser), "--continue", "--part", "--fragment-retries", "20", "--concurrent-fragments", "4",
    "-f", "bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b", "--merge-output-format", "mp4", "-o", path.join(dir, `${id}.%(ext)s`), watchUrl(id)];
}
export function classifyFailure(text) {
  const t = String(text || "");
  if (/ENOENT|command not found/i.test(t)) return "YTDLP_MISSING";
  if (/could not find .* cookies|cookies database|Operation not permitted.*Cookies|keyring|Safe Storage/i.test(t)) return "COOKIES_UNREADABLE";
  if (/confirm you.?re not a bot|Sign in to confirm|HTTP Error 429|Too Many Requests|HTTP Error 403|LOGIN_REQUIRED|unusual traffic/i.test(t)) return "YOUTUBE_BLOCKED";
  if (/Private video|Video unavailable|members-only|has been removed|Premieres in|live event will begin/i.test(t)) return "YOUTUBE_VIDEO_UNAVAILABLE";
  return "YOUTUBE_DOWNLOAD_FAILED";
}
/** Log-safe text: no URLs (signed streams, upload sessions), no bearer/device tokens, no cookie values. */
export function redact(text, secrets = []) {
  let s = String(text ?? "");
  for (const x of secrets) if (x && x.length >= 8) s = s.split(x).join("[redacted]");
  return s.replace(/https?:\/\/\S+/g, (u) => (/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(u) ? u : "[url]"))
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]").replace(/brb_[A-Za-z0-9_-]+/g, "[token]")
    .replace(/\b(SID|HSID|SSID|APISID|SAPISID|__Secure-[\w-]+|LOGIN_INFO|VISITOR_INFO1_LIVE)=[^;\s]+/g, "$1=[redacted]")
    .replace(/\s+/g, " ").trim().slice(0, 600);
}
/** Next byte to send for a Drive resumable session, from a status-query reply. null = session gone (start a new one). */
export function resumeOffset(status, rangeHeader) {
  if (status === 308) { const m = /bytes=0-(\d+)/.exec(String(rangeHeader || "")); return m ? Number(m[1]) + 1 : 0; }
  if (status === 200 || status === 201) return "done";
  return null;
}
export function chunks(size, from, chunk = UPLOAD_CHUNK) {
  const out = [];
  for (let a = from; a < size; a += chunk) out.push([a, Math.min(size, a + chunk) - 1]);
  return out;
}
export const driveName = (title, id) => `${String(title || "set").replace(/[\\/\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120)} [yt-${id}].mp4`;

// ---------- runtime ----------
const DIR = process.env.BLACKROOM_BRIDGE_DIR || path.join(os.homedir(), "Library", "Application Support", "BlackRoomBridge");
const DL = path.join(DIR, "downloads");
const STATE = path.join(DIR, "state.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let cfg = null, state = { job: null, lastSet: null, skip: {} }, paused = false, phase = "idle", lastError = null, queue = [], child = null, stopping = false;
let processed = [];

const log = (msg) => console.log(`${new Date().toISOString()} ${redact(msg, [cfg?.token])}`);
async function saveState() {
  await mkdir(DIR, { recursive: true });
  await writeFile(`${STATE}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(`${STATE}.tmp`, STATE);
}
async function hub(p, body, timeoutMs = 60_000) {
  const r = await fetch(`${cfg.hub}${p}`, { method: "POST", redirect: "manual", headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" }, body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(timeoutMs) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`hub ${p} HTTP ${r.status}: ${data.error || ""}`), { status: r.status, data });
  return data;
}
async function heartbeat() {
  const j = state.job;
  const r = await hub("/blackroom-bridge-agent/heartbeat", {
    phase: stopping ? "offline" : paused ? "paused" : phase, version: VERSION, lastError,
    current: j ? { videoId: j.videoId, title: j.title, bytesDone: j.bytesDone || 0, bytesTotal: j.size || 0 } : null,
    queue: queue.slice(0, 20).map((v) => ({ videoId: v.id, title: v.title })),
  }, 20_000);
  processed = Array.isArray(r.processed) ? r.processed : processed;
  if (r.paused && !paused) { log("Pausado desde la oficina: detengo y guardo el progreso."); stopChild(); }
  if (!r.paused && paused) log("Reanudado desde la oficina.");
  paused = r.paused === true;
  return r;
}
function stopChild() { if (child && child.exitCode === null) { try { child.kill("SIGTERM"); } catch { /* already gone */ } } }
class Paused extends Error {}
function runYtDlp(args, onLine) {
  return new Promise((resolve, reject) => {
    let err = "", out = "";
    child = spawn(cfg.ytDlp || "yt-dlp", args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => { out += d; if (out.length > 64_000_000) out = out.slice(-64_000_000); });
    child.stderr.on("data", (d) => { err = (err + d).slice(-20_000); onLine?.(String(d)); });
    child.on("error", (e) => { child = null; reject(Object.assign(new Error(String(e?.message || e)), { stderr: String(e?.message || e) })); });
    child.on("exit", (code) => { child = null; if (paused || stopping) return reject(new Paused()); code === 0 ? resolve(out) : reject(Object.assign(new Error(`yt-dlp salió con ${code}`), { stderr: err })); });
  });
}
async function partBytes(id) {
  let n = 0;
  for (const f of await readdir(DL).catch(() => [])) if (f.startsWith(id)) n += (await stat(path.join(DL, f)).catch(() => ({ size: 0 }))).size;
  return n;
}
async function listChannel() {
  for (const url of feedUrls()) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(30_000) }); if (r.ok) { const v = parseFeed(await r.text()); if (v.length) return v; } } catch { /* next feed */ }
  }
  throw new Error("No pude leer el feed del canal de Black Room.");
}
async function skipVideo(job, reason) {
  log(`Salto ${job.videoId} "${job.title}": ${reason} (no se vuelve a intentar).`);
  await hub("/blackroom-bridge-agent/done", { youtubeVideoId: job.videoId, title: job.title, skipped: reason });
  state.job = null; await saveState();
}

async function runJob() {
  const job = state.job;
  if (processed.includes(job.videoId)) { log(`${job.videoId} ya está procesado en el hub; lo descarto.`); state.job = null; await rm(path.join(DL, `${job.videoId}.mp4`), { force: true }); return saveState(); }
  const file = path.join(DL, `${job.videoId}.mp4`);
  if (job.stage === "check") {
    phase = "checking";
    const meta = JSON.parse(await runYtDlp(metaArgs(job.videoId, cfg.browser)));
    if (String(meta?.channel_id || "") !== CHANNEL_ID) return skipVideo(job, "YOUTUBE_NOT_OWN_CHANNEL");
    if (!(Number(meta?.duration) >= MIN_SET_SECONDS)) return skipVideo(job, "YOUTUBE_TOO_SHORT");
    job.title = String(meta.title || job.title).slice(0, 160); job.stage = "download"; await saveState();
  }
  if (job.stage === "download") {
    phase = "downloading";
    await mkdir(DL, { recursive: true });
    if (!(await stat(file).catch(() => null))) {
      log(`Bajando ${job.title} (${watchUrl(job.videoId)})${(await partBytes(job.videoId)) ? " — continúo la descarga anterior" : ""}`);
      const tick = setInterval(async () => { job.bytesDone = await partBytes(job.videoId); }, 5_000);
      try { await runYtDlp(downloadArgs(job.videoId, DL, cfg.browser)); } finally { clearInterval(tick); }
    }
    job.size = (await stat(file)).size; job.bytesDone = 0; job.stage = "upload"; await saveState();
    log(`Bajado: ${(job.size / 2 ** 30).toFixed(2)} GB`);
  }
  if (job.stage === "upload") {
    phase = "uploading";
    let from = 0;
    if (job.uploadUrl) {
      const q = await fetch(job.uploadUrl, { method: "PUT", headers: { "content-range": `bytes */${job.size}` } }).catch(() => null);
      const off = q ? resumeOffset(q.status, q.headers.get("range")) : null;
      if (off === "done") { const d = await q.json().catch(() => ({})); job.driveId = d.id; }
      else if (off === null) { job.uploadUrl = null; }
      else from = off;
    }
    if (!job.driveId && !job.uploadUrl) {
      const s = await hub("/blackroom-bridge-agent/upload-session", { name: driveName(job.title, job.videoId), size: job.size, youtubeVideoId: job.videoId, publishedAt: job.publishedAt });
      job.uploadUrl = s.uploadUrl; from = 0; await saveState();
    }
    if (!job.driveId) {
      if (from) log(`Continúo la subida a Drive en ${(from / 2 ** 30).toFixed(2)} GB`);
      const fh = await open(file, "r");
      try {
        for (const [a, b] of chunks(job.size, from)) {
          if (paused || stopping) throw new Paused();
          const buf = Buffer.alloc(b - a + 1);
          await fh.read(buf, 0, buf.length, a);
          let ok = false;
          for (let attempt = 0; attempt < 8 && !ok; attempt++) {
            const r = await fetch(job.uploadUrl, { method: "PUT", headers: { "content-range": `bytes ${a}-${b}/${job.size}` }, body: buf, signal: AbortSignal.timeout(15 * 60_000) }).catch(() => null);
            if (r && (r.status === 200 || r.status === 201)) { job.driveId = (await r.json().catch(() => ({}))).id; ok = true; }
            else if (r && r.status === 308) ok = true;
            else if (r && r.status >= 400 && r.status < 500 && r.status !== 429) { job.uploadUrl = null; await saveState(); throw new Error(`Drive rechazó la subida (HTTP ${r.status}); abro una sesión nueva.`); }
            else await sleep(Math.min(120_000, 2_000 * 2 ** attempt));
          }
          if (!ok) throw new Error("Drive no respondió a la subida.");
          job.bytesDone = b + 1; await saveState();
        }
      } finally { await fh.close(); }
    }
    if (!job.driveId) throw new Error("Drive terminó la subida sin devolver el id.");
    job.stage = "done"; await saveState();
  }
  if (job.stage === "done") {
    await hub("/blackroom-bridge-agent/done", { youtubeVideoId: job.videoId, title: job.title, driveId: job.driveId });
    log(`Listo en Drive: ${job.title}. Los clips los corta la nube.`);
    state.lastSet = { videoId: job.videoId, title: job.title, at: new Date().toISOString() };
    state.job = null; await saveState();
    await rm(file, { force: true });
  }
}

async function main() {
  cfg = JSON.parse(await readFile(path.join(DIR, "config.json"), "utf8"));
  if (!cfg?.hub || !cfg?.token) throw new Error("Falta config.json (hub/token). Reinstala desde la oficina.");
  try { state = { ...state, ...JSON.parse(await readFile(STATE, "utf8")) }; } catch { /* first run */ }
  state.skip ||= {};
  const shutdown = async (sig) => {
    if (stopping) return; stopping = true;
    log(`${sig}: apago limpio; el trabajo sigue donde quedó al volver.`);
    stopChild(); await saveState().catch(() => undefined);
    phase = "offline"; await heartbeat().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  setInterval(() => heartbeat().catch((e) => { if (e?.status === 401) { log("Token revocado: me detengo."); process.exit(0); } }), HEARTBEAT_MS).unref();
  log(`Puente Black Room ${VERSION} en marcha (navegador: ${cfg.browser}).`);
  let blockedUntil = 0;
  while (!stopping) {
    try { await heartbeat(); }
    catch (e) { if (e?.status === 401) { log("Token inválido o revocado: genera uno nuevo en la oficina y reinstala."); await sleep(15 * 60_000); continue; } log(`Hub no responde: ${e?.message || e}`); await sleep(60_000); continue; }
    if (paused) { phase = "paused"; await sleep(HEARTBEAT_MS); continue; }
    if (Date.now() < blockedUntil) { await sleep(HEARTBEAT_MS); continue; }
    try {
      if (!state.job) {
        phase = "checking";
        queue = pickQueue(await listChannel(), processed, state.skip);
        const next = queue[0];
        if (!next) { phase = "idle"; lastError = null; await sleep(15 * 60_000); continue; }
        state.job = { videoId: next.id, title: next.title, publishedAt: next.publishedAt, stage: "check", bytesDone: 0 };
        await saveState();
      }
      await runJob();
      lastError = null; phase = "idle";
    } catch (e) {
      if (e instanceof Paused) continue;
      const text = `${e?.stderr || ""} ${e?.message || e}`;
      const reason = classifyFailure(text);
      lastError = `${reason}: ${redact(text, [cfg.token]).slice(-240)}`;
      log(lastError);
      if (reason === "YOUTUBE_VIDEO_UNAVAILABLE" && state.job) { await skipVideo(state.job, "YOUTUBE_VIDEO_UNAVAILABLE").catch(() => undefined); continue; }
      if (e?.data?.processed && state.job) { state.job = null; await saveState(); continue; }
      phase = reason === "YOUTUBE_BLOCKED" || reason === "COOKIES_UNREADABLE" ? "blocked" : "error";
      if (reason === "COOKIES_UNREADABLE") log("No pude leer las cookies del navegador. Chrome: acepta 'Permitir siempre' en el aviso del Llavero. Safari: da Acceso total al disco a Terminal/node en Ajustes > Privacidad.");
      if (reason === "YOUTUBE_BLOCKED") log("YouTube pidió verificación: abre youtube.com en el navegador con tu cuenta y vuelve a intentar. Reintento en 30 min.");
      blockedUntil = Date.now() + (phase === "blocked" ? 30 : 5) * 60_000;
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(redact(`Puente detenido: ${e?.message || e}`, [cfg?.token])); process.exit(1); });
}
