// Black Room Mac bridge + "Clips Black Room" controls.
// GitHub runners are blocked by YouTube, so Robert's Mac downloads the sets of Black Room's own channel on his home
// connection (yt-dlp --cookies-from-browser) and uploads them to the Drive sets folder; the cloud clips run cuts and
// schedules the clips. This module keeps the shared control state (pause/start, publishing schedule, per-device
// tokens, heartbeat, processed YouTube ids) in the Social Hub kv (Postgres) and serves:
//   /api/blackroom-bridge/*          owner only (office panel)
//   /blackroom-bridge-agent/*        the Mac worker, Bearer per-device token (only a SHA-256 hash is stored)
//   /blackroom-bridge/install.sh     public installer (no secret inside; it asks for the token on the Mac)
//   /blackroom-bridge/worker.mjs     public worker source (no secret inside)
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import express, { type Express, type Request, type Response } from "express";
import { BLACKROOM_YT_CHANNEL_ID, MIN_SET_SECONDS, YT_VIDEO_ID } from "./blackroom-ingest";
import { createSetUploadSession, classifyDriveSetsError, MAC_BRIDGE_SOURCE } from "./drive-sets";

export const BRIDGE_STATE_KEY = "agent-state:blackroom-bridge";
/** The cloud clips ledger (script/blackroom-cloud-clips.ts, AGENT = "blackroom-cloud"). */
export const CLIPS_STATE_KEY = "agent-state:blackroom-cloud";
export const ONLINE_WINDOW_MS = 3 * 60_000;
export const BRIDGE_TZ = "America/New_York";
export const TOKEN_PREFIX = "brb_";
export const SKIP_REASONS = ["YOUTUBE_NOT_OWN_CHANNEL", "YOUTUBE_TOO_SHORT", "YOUTUBE_VIDEO_UNAVAILABLE"] as const;
export type BridgePhase = "idle" | "checking" | "downloading" | "uploading" | "paused" | "blocked" | "error" | "offline";
const PHASES: BridgePhase[] = ["idle", "checking", "downloading", "uploading", "paused", "blocked", "error", "offline"];

export interface ClipSchedule { days: number[]; times: string[]; perDay: number; timezone: string }
export const DEFAULT_SCHEDULE: ClipSchedule = { days: [0, 1, 2, 3, 4, 5, 6], times: ["12:00", "15:00", "18:00", "21:00"], perDay: 4, timezone: BRIDGE_TZ };

export interface BridgeHeartbeat {
  at: string; phase: BridgePhase; current: { videoId: string; title: string; bytesDone: number; bytesTotal: number } | null;
  queue: Array<{ videoId: string; title: string }>; lastError: string | null; version: string | null;
}
export interface BridgeDevice { id: string; name: string; tokenHash: string; createdAt: string; lastSeenAt: string | null; revokedAt: string | null; heartbeat: BridgeHeartbeat | null }
export interface ProcessedVideo { title: string; at: string; driveId?: string; skipped?: string; deviceId?: string }
export interface BridgeState {
  devices: BridgeDevice[];
  bridge: { paused: boolean; changedAt: string | null };
  clips: { paused: boolean; changedAt: string | null; schedule: ClipSchedule };
  processed: Record<string, ProcessedVideo>;
  lastSet: { videoId: string; title: string; driveId: string | null; at: string } | null;
}

export function emptyBridgeState(): BridgeState {
  return { devices: [], bridge: { paused: false, changedAt: null }, clips: { paused: false, changedAt: null, schedule: { ...DEFAULT_SCHEDULE } }, processed: {}, lastSet: null };
}
/** Accepts whatever is stored (or nothing) and fills the gaps, so old/partial records never crash a route. */
export function normalizeBridgeState(raw: any): BridgeState {
  const base = emptyBridgeState();
  if (!raw || typeof raw !== "object") return base;
  return {
    devices: Array.isArray(raw.devices) ? raw.devices.filter((d: any) => d && typeof d.id === "string" && typeof d.tokenHash === "string") : [],
    bridge: { paused: raw.bridge?.paused === true, changedAt: raw.bridge?.changedAt ?? null },
    clips: { paused: raw.clips?.paused === true, changedAt: raw.clips?.changedAt ?? null, schedule: (() => { try { return validateSchedule(raw.clips?.schedule ?? DEFAULT_SCHEDULE); } catch { return { ...DEFAULT_SCHEDULE }; } })() },
    processed: raw.processed && typeof raw.processed === "object" ? raw.processed : {},
    lastSet: raw.lastSet ?? null,
  };
}

/** Days 0 (Sunday) .. 6, times "HH:MM" (America/New_York), perDay <= number of times. Throws a Spanish message. */
export function validateSchedule(input: any): ClipSchedule {
  const days = Array.from(new Set((Array.isArray(input?.days) ? input.days : []).map(Number))).filter((d: any) => Number.isInteger(d) && d >= 0 && d <= 6).sort() as number[];
  const times = Array.from(new Set((Array.isArray(input?.times) ? input.times : []).map((t: any) => String(t).trim()))).filter((t: any) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)).sort() as string[];
  if (!days.length) throw new Error("Elige al menos un día para publicar.");
  if (!times.length || times.length > 8) throw new Error("Elige entre 1 y 8 horas de publicación (HH:MM).");
  const perDay = Math.floor(Number(input?.perDay ?? times.length));
  if (!(perDay >= 1 && perDay <= times.length)) throw new Error(`Publicaciones por día debe estar entre 1 y ${times.length} (una por hora elegida).`);
  return { days, times, perDay, timezone: BRIDGE_TZ };
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export function newDeviceToken(): string { return `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`; }

/** Device for a Bearer token (constant-time hash compare); revoked devices never match. */
export function findDevice(state: BridgeState, token: string): BridgeDevice | null {
  if (!token.startsWith(TOKEN_PREFIX) || token.length < 40) return null;
  const got = Buffer.from(hashToken(token), "hex");
  for (const d of state.devices) {
    if (d.revokedAt) continue;
    const want = Buffer.from(d.tokenHash, "hex");
    if (want.length === got.length && timingSafeEqual(want, got)) return d;
  }
  return null;
}

export const isOnline = (d: Pick<BridgeDevice, "lastSeenAt" | "revokedAt" | "heartbeat">, now = Date.now()) =>
  !d.revokedAt && d.heartbeat?.phase !== "offline" && Number.isFinite(Date.parse(d.lastSeenAt || "")) && now - Date.parse(d.lastSeenAt!) <= ONLINE_WINDOW_MS;

const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f]+/g, " ").replace(/https?:\/\/\S+/g, "[url]").replace(/Bearer\s+\S+/gi, "Bearer [redacted]").replace(/brb_[A-Za-z0-9_-]+/g, "[token]").trim().slice(0, max);
/** Heartbeat body from the Mac, sanitised (no URLs, no tokens, bounded sizes). */
export function sanitizeHeartbeat(body: any, now = new Date()): BridgeHeartbeat {
  const phase = PHASES.includes(body?.phase) ? body.phase : "idle";
  const c = body?.current;
  const current = c && YT_VIDEO_ID.test(String(c.videoId || "")) ? {
    videoId: String(c.videoId), title: clean(c.title, 160),
    bytesDone: Math.max(0, Math.floor(Number(c.bytesDone) || 0)), bytesTotal: Math.max(0, Math.floor(Number(c.bytesTotal) || 0)),
  } : null;
  const queue = (Array.isArray(body?.queue) ? body.queue : []).filter((q: any) => YT_VIDEO_ID.test(String(q?.videoId || ""))).slice(0, 20)
    .map((q: any) => ({ videoId: String(q.videoId), title: clean(q.title, 160) }));
  return { at: now.toISOString(), phase, current, queue, lastError: body?.lastError ? clean(body.lastError, 300) : null, version: body?.version ? clean(body.version, 40) : null };
}

/** Every YouTube id the bridge must never download again: its own ledger plus everything the cloud clips run handled. */
export function processedIds(state: BridgeState, clips: any): string[] {
  const ids = new Set(Object.keys(state.processed));
  for (const k of Object.keys(clips?.youtube || {})) ids.add(k);
  for (const [k, s] of Object.entries<any>(clips?.sets || {})) { if (k.startsWith("yt:")) ids.add(k.slice(3)); if (s?.youtubeId) ids.add(String(s.youtubeId)); }
  return Array.from(ids).filter((id) => YT_VIDEO_ID.test(id)).sort();
}

/** What the office panel shows (never token hashes). */
export function bridgeView(state: BridgeState, clips: any, now = Date.now()) {
  const devices = state.devices.filter((d) => !d.revokedAt).map((d) => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, online: isOnline(d, now), heartbeat: d.heartbeat }));
  const live = devices.find((d) => d.online) || devices.sort((a, b) => Date.parse(b.lastSeenAt || "0") - Date.parse(a.lastSeenAt || "0"))[0] || null;
  const sets = Object.values<any>(clips?.sets || {});
  const lastClipSet = sets.sort((a, b) => Date.parse(b?.processedAt || "0") - Date.parse(a?.processedAt || "0"))[0] || null;
  const upcoming = sets.flatMap((s) => (s?.clips || []).map((c: any) => ({ dj: s.dj, publishAt: c.publishAt, networks: c.networks || ["facebook"] })))
    .filter((c) => Date.parse(c.publishAt) > now).sort((a, b) => Date.parse(a.publishAt) - Date.parse(b.publishAt)).slice(0, 10);
  return {
    bridge: {
      paused: state.bridge.paused, changedAt: state.bridge.changedAt, online: Boolean(live?.online), device: live, devices,
      lastSet: state.lastSet, queue: live?.heartbeat?.queue ?? [], processedCount: Object.keys(state.processed).length, channelId: BLACKROOM_YT_CHANNEL_ID,
    },
    clips: {
      paused: state.clips.paused, changedAt: state.clips.changedAt, schedule: state.clips.schedule,
      lastSet: lastClipSet ? { name: lastClipSet.name, dj: lastClipSet.dj, processedAt: lastClipSet.processedAt } : null,
      lastYoutube: clips?.lastYoutube ?? null, upcoming, setsCount: sets.length,
    },
  };
}

/** The one line Robert pastes in the Mac Terminal. The token is asked for by the installer (hidden), never put in history. */
export const installCommand = (base: string) => `curl -fsSL ${base}/blackroom-bridge/install.sh | bash`;
export const uninstallCommand = (base: string) => `curl -fsSL ${base}/blackroom-bridge/install.sh | bash -s -- uninstall`;

export function publicBase(req: Pick<Request, "protocol" | "get">): string {
  const env = (process.env.BLACKROOM_BRIDGE_PUBLIC_URL || "").trim().replace(/\/$/, "");
  if (/^https:\/\/[^\s/]+$/.test(env)) return env;
  const host = String(req.get("host") || "").replace(/[^A-Za-z0-9.:-]/g, "");
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  return `${local ? req.protocol : "https"}://${host}`;
}

/** Fills the installer template: only the hub URL is substituted (validated), nothing secret. */
export function renderInstaller(template: string, base: string): string {
  if (!/^https?:\/\/[A-Za-z0-9.:-]+$/.test(base)) throw new Error("URL del hub inválida.");
  return template.split("__BLACKROOM_HUB_URL__").join(base);
}

export interface BridgeDeps {
  isOwner: (req: Request) => boolean;
  ready: () => Promise<void>;
  load: (key: string) => Promise<string | null>;
  save: (key: string, value: string) => Promise<void>;
  uploadSession?: typeof createSetUploadSession;
  scriptDir?: string;
}

export function registerBlackRoomBridgeRoutes(app: Pick<Express, "get" | "post">, deps: BridgeDeps) {
  const readState = async () => normalizeBridgeState(JSON.parse((await deps.load(BRIDGE_STATE_KEY)) || "null"));
  const readClips = async () => { try { return JSON.parse((await deps.load(CLIPS_STATE_KEY)) || "null"); } catch { return null; } };
  const writeState = (s: BridgeState) => deps.save(BRIDGE_STATE_KEY, JSON.stringify(s));
  // Serialises read-modify-write so two heartbeats (or a heartbeat and a click) never drop each other's change.
  let chain: Promise<unknown> = Promise.resolve();
  const mutate = <T>(fn: (s: BridgeState) => T | Promise<T>): Promise<T> => {
    const next = chain.then(async () => { await deps.ready(); const s = await readState(); const out = await fn(s); await writeState(s); return out; });
    chain = next.catch(() => undefined);
    return next;
  };
  const fail = (res: Response, e: unknown, status = 400) => res.status(status).json({ error: e instanceof Error ? e.message : "Error" });
  const owner = (work: (req: Request) => unknown) => async (req: Request, res: Response) => {
    if (!deps.isOwner(req)) return res.status(403).json({ error: "Solo el propietario puede controlar el puente del Mac." });
    res.set("Cache-Control", "no-store");
    try { res.json(await work(req)); } catch (e) { fail(res, e); }
  };
  const status = async () => { await deps.ready(); return bridgeView(await readState(), await readClips()); };

  app.get("/api/blackroom-bridge/status", owner(status));
  app.post("/api/blackroom-bridge/control", express.json({ limit: "8kb" }), owner(async (req) => {
    const agent = String(req.body?.agent || ""), action = String(req.body?.action || "");
    if (!["bridge", "clips"].includes(agent) || !["start", "pause"].includes(action)) throw new Error("Acción inválida.");
    await mutate((s) => { const t = agent === "bridge" ? s.bridge : s.clips; t.paused = action === "pause"; t.changedAt = new Date().toISOString(); });
    return status();
  }));
  app.post("/api/blackroom-bridge/schedule", express.json({ limit: "8kb" }), owner(async (req) => {
    const schedule = validateSchedule(req.body);
    await mutate((s) => { s.clips.schedule = schedule; s.clips.changedAt = new Date().toISOString(); });
    return status();
  }));
  app.post("/api/blackroom-bridge/devices", express.json({ limit: "8kb" }), owner(async (req) => {
    const name = clean(req.body?.name || "Mac de Robert", 60) || "Mac de Robert";
    const token = newDeviceToken();
    const device = await mutate((s) => {
      if (s.devices.filter((d) => !d.revokedAt).length >= 5) throw new Error("Máximo 5 Macs activos; revoca uno antes.");
      const d: BridgeDevice = { id: randomBytes(6).toString("hex"), name, tokenHash: hashToken(token), createdAt: new Date().toISOString(), lastSeenAt: null, revokedAt: null, heartbeat: null };
      s.devices.push(d);
      return { id: d.id, name: d.name, createdAt: d.createdAt };
    });
    const base = publicBase(req);
    // The token is returned once, to the owner's browser only; it is never stored in clear or logged.
    return { device, token, installCommand: installCommand(base), uninstallCommand: uninstallCommand(base) };
  }));
  app.post("/api/blackroom-bridge/devices/:id/revoke", owner(async (req) => {
    await mutate((s) => { const d = s.devices.find((x) => x.id === String(req.params.id)); if (!d) throw new Error("Mac no encontrado."); d.revokedAt = new Date().toISOString(); });
    return status();
  }));
  app.get("/api/blackroom-bridge/install-command", owner((req) => ({ installCommand: installCommand(publicBase(req)), uninstallCommand: uninstallCommand(publicBase(req)) })));

  // ---- Mac worker ----
  const device = async (req: Request, res: Response): Promise<BridgeDevice | null> => {
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
    await deps.ready();
    const d = findDevice(await readState(), token);
    if (!d) { res.status(401).json({ error: "Token del Mac inválido o revocado. Genera uno nuevo en la oficina y reinstala." }); return null; }
    res.set("Cache-Control", "no-store");
    return d;
  };
  app.post("/blackroom-bridge-agent/heartbeat", express.json({ limit: "64kb" }), async (req, res) => {
    try {
      const d = await device(req, res); if (!d) return;
      const hb = sanitizeHeartbeat(req.body);
      const s = await mutate((st) => { const x = st.devices.find((y) => y.id === d.id); if (x) { x.lastSeenAt = hb.at; x.heartbeat = hb; } return st; });
      res.json({ paused: s.bridge.paused, processed: processedIds(s, await readClips()), channelId: BLACKROOM_YT_CHANNEL_ID, minSeconds: MIN_SET_SECONDS, pollSeconds: 900 });
    } catch (e) { fail(res, e, 500); }
  });
  app.post("/blackroom-bridge-agent/upload-session", express.json({ limit: "20kb" }), async (req, res) => {
    try {
      const d = await device(req, res); if (!d) return;
      const s = await readState();
      const id = String(req.body?.youtubeVideoId || "");
      if (!YT_VIDEO_ID.test(id)) return res.status(400).json({ error: "ID de YouTube inválido." });
      if (s.bridge.paused) return res.status(423).json({ error: "El puente está en pausa." });
      if (processedIds(s, await readClips()).includes(id)) return res.status(409).json({ error: "Ese video ya fue procesado; no se sube otra vez.", processed: true });
      const out = await (deps.uploadSession ?? createSetUploadSession)({ name: String(req.body?.name || ""), size: Number(req.body?.size), youtubeVideoId: id, source: MAC_BRIDGE_SOURCE, publishedAt: String(req.body?.publishedAt || "") });
      res.json(out);
    } catch (e) { const c = classifyDriveSetsError(e); res.status(c.status).json(c); }
  });
  app.post("/blackroom-bridge-agent/done", express.json({ limit: "20kb" }), async (req, res) => {
    try {
      const d = await device(req, res); if (!d) return;
      const id = String(req.body?.youtubeVideoId || "");
      const skipped = req.body?.skipped ? String(req.body.skipped) : "";
      const driveId = req.body?.driveId ? String(req.body.driveId) : "";
      if (!YT_VIDEO_ID.test(id)) return res.status(400).json({ error: "ID de YouTube inválido." });
      if (skipped && !(SKIP_REASONS as readonly string[]).includes(skipped)) return res.status(400).json({ error: "Motivo inválido." });
      if (!skipped && !/^[A-Za-z0-9_-]{10,128}$/.test(driveId)) return res.status(400).json({ error: "Falta el id de Drive." });
      const title = clean(req.body?.title, 160);
      await mutate((s) => {
        const at = new Date().toISOString();
        s.processed[id] = { title, at, deviceId: d.id, ...(skipped ? { skipped } : { driveId }) };
        if (!skipped) s.lastSet = { videoId: id, title, driveId, at };
      });
      res.json({ ok: true });
    } catch (e) { fail(res, e, 500); }
  });

  // ---- Public installer + worker source (no secrets inside) ----
  const scriptDir = deps.scriptDir ?? path.resolve(process.cwd(), "script");
  app.get("/blackroom-bridge/install.sh", async (req, res) => {
    try {
      const tpl = await readFile(path.join(scriptDir, "blackroom-mac-bridge-install.sh"), "utf8");
      res.set("Cache-Control", "no-store").type("text/x-shellscript").send(renderInstaller(tpl, publicBase(req)));
    } catch { res.status(500).type("text/plain").send("echo 'No se encontró el instalador en el servidor.'; exit 1\n"); }
  });
  app.get("/blackroom-bridge/worker.mjs", async (_req, res) => {
    try { res.set("Cache-Control", "no-store").type("text/javascript").send(await readFile(path.join(scriptDir, "blackroom-mac-bridge.mjs"), "utf8")); }
    catch { res.status(500).type("text/plain").send("// worker no disponible\n"); }
  });
}
