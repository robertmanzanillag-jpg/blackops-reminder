// "Montador de canales cristianos" (GitHub Actions, $0 AI): queues Bible-teaching videos for the channel
// "Caminando con Dios" in the Social Hub, several per day (America/New_York), series and chapters in order.
// Content comes from a separate private repo, checked out into CANAL_CRISTIANO_CONTENT_DIR:
//   plan/partes.json     [{ id, libro, cap, parte, de_partes, titulo, personajes }]
//   plan/captions.json   { "<id>": entry } or [{ id, ...entry }]; entry = "text" or
//                        { caption|texto, title|titulo, youtube|tiktok|facebook: "text" | { caption, title } }
//   salida/<id>.mp4      vertical video, cover included as its first frame (the hub cannot set thumbnails)
// Safety: dry run unless CANAL_CRISTIANO_DRY_RUN="false"; posts only to the channel's own accounts (never to the
// accounts of another brand); a part recorded in the ledger is never queued again.
// This repository and its Actions logs are PUBLIC: log part ids and times only, never titles or captions.
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { METRICOOL_IMPORTED_ACCOUNTS } from "../shared/social-hub-accounts";
import type { SocialPostTarget } from "../shared/social-hub";
import { zonedToIso } from "../server/social-hub/metricool-calendar";

const execRun = promisify(execFile);
export const AGENT = "canal-cristiano";
export const BRAND = "caminando-con-dios";
export const TZ = "America/New_York";
export const DEFAULT_TIMES = ["07:00", "10:00", "13:00", "17:00", "20:00"];
/** The hub's public edge answers 413 above ~32 MB (see script/blackroom-cloud-clips.ts). */
export const MAX_BYTES = 30 * 2 ** 20;
const MIN_LEAD_MS = 30 * 60_000;

/** X is left out: the hub cannot upload video to X yet (server/social-hub/providers.ts, xProvider). */
export const NETWORKS = ["youtube", "facebook", "tiktok"] as const;
export type Network = (typeof NETWORKS)[number];
const HANDLES: Record<Network, string> = { youtube: "@caminandocondios175", tiktok: "@caminandocondios97", facebook: "caminando con dios" };

export interface Part { id: string; libro: string; cap: number; parte: number; de_partes?: number; titulo?: string }
export interface HubAccount { network: string; accountId: string; label?: string | null }
export interface HubPost { id: string; status?: string; publishAt?: string; targets?: Array<{ network?: string; options?: Record<string, unknown> }> }
export interface Entry { postId: string; publishAt: string; networks: string[]; status?: string; cleaned?: boolean }
export interface Ledger { parts: Record<string, Entry> }
export interface Copy { caption: string; title: string }

export function parseNetworks(raw: string | undefined): Network[] {
  const list = (raw?.trim() || "youtube,facebook").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const bad = list.filter((n) => !(NETWORKS as readonly string[]).includes(n));
  if (bad.length || !list.length) throw new Error(`CANAL_CRISTIANO_NETWORKS no admite: ${bad.join(",") || "(vacío)"}. Opciones: ${NETWORKS.join(",")}.`);
  return list as Network[];
}

/** Every account that belongs to another business; the channel agent can never post to one of these. */
const foreignIds = new Set(METRICOOL_IMPORTED_ACCOUNTS.map((a) => a.accountId));
const isForeign = (a: HubAccount) => foreignIds.has(String(a.accountId)) || /black\s*room/i.test(`${a.label || ""} ${a.accountId}`);

/** Exactly one channel account per wanted network; anything missing or ambiguous is reported, never guessed. */
export function channelAccounts(accounts: HubAccount[], networks: Network[], pinned: Partial<Record<Network, string>> = {}) {
  const found: Partial<Record<Network, HubAccount>> = {};
  const missing: Network[] = [];
  for (const n of networks) {
    const hits = (accounts || []).filter((a) => {
      if (a.network !== n || isForeign(a)) return false;
      if (pinned[n]) return a.accountId === pinned[n];
      const label = String(a.label || "").trim().toLowerCase();
      // YouTube labels read "Title (@handle)".
      return label === HANDLES[n] || (n === "youtube" && label.endsWith(`(${HANDLES[n]})`));
    });
    if (hits.length === 1) found[n] = hits[0]; else missing.push(n);
  }
  return { found, missing };
}

/** Series in the given order (others after, as they first appear), then chapter, then part. */
export function orderParts(parts: Part[], series: string[]): Part[] {
  const order = [...series];
  for (const p of parts) if (!order.includes(p.libro)) order.push(p.libro);
  return [...parts].sort((a, b) => order.indexOf(a.libro) - order.indexOf(b.libro) || a.cap - b.cap || a.parte - b.parte);
}

export function copyFor(captions: unknown, part: Part, network: Network): Copy | null {
  const all: any = captions || {};
  const entry: any = Array.isArray(all) ? all.find((e) => e?.id === part.id) : all[part.id];
  if (!entry) return null;
  const own: any = typeof entry === "string" ? null : entry[network];
  const text = (v: any): string => String((typeof v === "string" ? v : v?.caption ?? v?.texto ?? v?.description) ?? "").trim();
  const caption = text(own) || text(entry);
  if (!caption) return null;
  const book = part.libro.charAt(0).toUpperCase() + part.libro.slice(1);
  const title = String(own?.title ?? own?.titulo ?? entry.title ?? entry.titulo ?? "").trim()
    || `${book} ${part.cap}${part.de_partes && part.de_partes > 1 ? ` (${part.parte}/${part.de_partes})` : ""}: ${part.titulo || "Caminando con Dios"}`;
  return { caption, title };
}

/** `count` times spread over the day's list. */
export function pickTimes(times: string[], count: number): string[] {
  const n = Math.min(times.length, Math.max(1, count));
  return Array.from({ length: n }, (_, i) => times[n === 1 ? 0 : Math.round((i * (times.length - 1)) / (n - 1))]);
}

const dayOf = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso));

/** Open slots from today on, at least 30 minutes ahead, never more than times.length per New York day. */
export function freeSlots(ledger: Ledger, now: Date, times: string[], daysAhead: number): string[] {
  const used = Object.values(ledger.parts).filter((e) => e.status !== "cancelled").map((e) => e.publishAt);
  const out: string[] = [];
  const today = dayOf(now.toISOString());
  for (let i = 0; i < daysAhead; i++) {
    const day = new Date(Date.parse(`${today}T12:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    let room = times.length - used.filter((at) => dayOf(at) === day).length;
    for (const t of times) {
      const at = zonedToIso(`${day}T${t}:00`, TZ);
      if (room > 0 && !used.includes(at) && Date.parse(at) - now.getTime() >= MIN_LEAD_MS) { out.push(at); room--; }
    }
  }
  return out;
}

/** Updates statuses from the hub and adopts posts the ledger lost (crash between queueing and saving). */
export function reconcile(ledger: Ledger, posts: HubPost[]): Ledger {
  for (const p of posts) {
    const partId = String(p.targets?.find((t) => t.options?.partId)?.options?.partId || "");
    if (!partId || !p.publishAt) continue;
    const known = ledger.parts[partId];
    if (known && known.postId !== p.id) continue;
    ledger.parts[partId] = { ...known, postId: p.id, publishAt: p.publishAt, networks: (p.targets || []).map((t) => String(t.network)), status: p.status };
  }
  return ledger;
}

async function main(env = process.env) {
  const dry = env.CANAL_CRISTIANO_DRY_RUN !== "false";
  const base = (env.SOCIAL_HUB_URL || "https://robplanner.replit.app").replace(/\/$/, "");
  const token = env.SOCIAL_HUB_AGENT_TOKEN || "";
  const dir = path.resolve(env.CANAL_CRISTIANO_CONTENT_DIR || "contenido");
  if (!dry && token.length < 32) throw new Error("Falta SOCIAL_HUB_AGENT_TOKEN.");

  const api = async (p: string, init: RequestInit = {}): Promise<any> => {
    const r = await fetch(`${base}${p}`, { redirect: "manual", ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers || {}) }, signal: AbortSignal.timeout(5 * 60_000) });
    // The body is not echoed: hub errors can quote captions and this log is public.
    if (!r.ok || !/json/i.test(r.headers.get("content-type") || "")) throw new Error(`${init.method || "GET"} ${p.split("?")[0]} -> HTTP ${r.status}`);
    return r.json();
  };
  const post = (p: string, body: unknown) => api(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  const readJson = async (file: string) => {
    try { return JSON.parse(await readFile(path.join(dir, file), "utf8")); }
    catch { throw new Error(`No pude leer ${file} del repo de contenido.`); }
  };
  const parts: Part[] = await readJson("plan/partes.json");
  if (!Array.isArray(parts) || parts.some((p) => !/^[a-z0-9-]{1,60}$/.test(String(p?.id)))) throw new Error("plan/partes.json no tiene la forma esperada.");
  const captions = await readJson("plan/captions.json");

  const networks = parseNetworks(env.CANAL_CRISTIANO_NETWORKS);
  let found: Partial<Record<Network, HubAccount>> = {};
  let ledger: Ledger = { parts: {} };
  const save = () => (dry ? Promise.resolve() : post(`/social-hub-agent/state/${AGENT}`, ledger));
  if (token.length >= 32) {
    const match = channelAccounts(await api("/social-hub-agent/accounts"), networks, {
      youtube: env.CANAL_CRISTIANO_YOUTUBE_ID, tiktok: env.CANAL_CRISTIANO_TIKTOK_ID, facebook: env.CANAL_CRISTIANO_FACEBOOK_ID,
    });
    found = match.found;
    if (match.missing.length) {
      const msg = `Cuentas de Caminando con Dios sin conectar (o ambiguas) en el Social Hub: ${match.missing.join(", ")}.`;
      if (!dry) throw new Error(`${msg} No programo nada.`);
      console.warn(`::warning::${msg}`);
    }
    const stored = await api(`/social-hub-agent/state/${AGENT}`);
    ledger = { parts: { ...(stored?.parts || {}) } };
    reconcile(ledger, await api(`/social-hub-agent/posts?agent=${AGENT}`));
    // Also proves the ledger can be written before anything is queued.
    await save();
    if (!dry) for (const e of Object.values(ledger.parts)) {
      if (e.status !== "published" || e.cleaned) continue;
      await post("/social-hub-agent/media/cleanup", { postId: e.postId }).then(() => { e.cleaned = true; }).catch(() => undefined);
    }
    await save();
  } else console.log("Dry run sin token: no consulto el Social Hub (cuentas y registro vacíos).");

  for (const [id, e] of Object.entries(ledger.parts)) if (e.status === "partially_published") console.warn(`::warning::${id} salió solo en algunas redes; revísalo en /social-hub.`);
  const failed = Object.entries(ledger.parts).filter(([, e]) => e.status === "failed").map(([id]) => id);
  if (failed.length) {
    const msg = `Partes que no salieron en ninguna red: ${failed.join(", ")}. Muévelas (o cancélalas) en /social-hub; no sigo para no romper el orden.`;
    if (!dry) throw new Error(msg);
    console.warn(`::warning::${msg}`);
  }

  const skip = new Set((env.CANAL_CRISTIANO_SKIP || "").split(",").map((s) => s.trim()).filter(Boolean));
  const series = (env.CANAL_CRISTIANO_SERIES || "mateo,enoc").split(",").map((s) => s.trim()).filter(Boolean);
  const pending = orderParts(parts, series).filter((p) => !ledger.parts[p.id] && !skip.has(p.id));
  const times = (env.CANAL_CRISTIANO_TIMES || "").split(",").map((s) => s.trim()).filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)).sort();
  // The hub refuses a 4th YouTube upload a day unless SOCIAL_HUB_YOUTUBE_CHANNEL_CAPS raises this channel's cap, so
  // the whole day is limited to what YouTube takes: otherwise some parts would be missing there for good.
  const wanted = Math.min(8, Math.max(1, Number(env.CANAL_CRISTIANO_PER_DAY || 5)));
  const perDay = networks.includes("youtube") ? Math.min(wanted, Math.max(1, Number(env.CANAL_CRISTIANO_YOUTUBE_CAP || 3))) : wanted;
  if (perDay < wanted) console.warn(`::warning::${perDay} videos por día y no ${wanted}: tope de YouTube en el Social Hub.`);
  const slots = freeSlots(ledger, new Date(), pickTimes(times.length ? times : DEFAULT_TIMES, perDay), Math.min(7, Math.max(1, Number(env.CANAL_CRISTIANO_DAYS_AHEAD || 2))));
  console.log(`${pending.length} partes pendientes, ${slots.length} huecos libres, redes ${networks.join(",")}${dry ? " (dry run: no subo ni programo)" : ""}.`);

  let queued = 0;
  for (const [i, at] of slots.entries()) {
    const part = pending[i];
    if (!part) break;
    const copies = new Map(networks.map((n) => [n, copyFor(captions, part, n)]));
    // A gap would break the order, so the first part that is not ready stops the run.
    const stop = (why: string) => console.warn(`::warning::${part.id}: ${why}. Paro aquí para no saltar el orden.`);
    if (networks.some((n) => !copies.get(n))) { stop("sin caption en plan/captions.json"); break; }
    const file = path.join(dir, "salida", `${part.id}.mp4`);
    let size = await stat(file).then((s) => s.size, () => 0);
    if (!size && env.CANAL_CRISTIANO_RENDER === "true") {
      // Private code: it gets no tokens and its output stays out of the public log.
      const clean = { PATH: env.PATH, HOME: env.HOME, LANG: env.LANG || "C.UTF-8" };
      await execRun("python3", ["scripts/clips.py", part.id], { cwd: dir, env: clean, maxBuffer: 64 * 2 ** 20, timeout: 20 * 60_000 })
        .catch(() => console.warn(`::warning::${part.id}: scripts/clips.py falló.`));
      size = await stat(file).then((s) => s.size, () => 0);
    }
    if (!size) { stop("falta salida/<id>.mp4"); break; }
    if (size > MAX_BYTES) { stop(`el video pesa ${Math.round(size / 2 ** 20)} MB y el Social Hub admite 30`); break; }
    if (dry) { console.log(`[dry] ${part.id} -> ${at}`); queued++; continue; }
    const media = await api("/social-hub-agent/media", { method: "POST", headers: { "content-type": "video/mp4", "x-filename": `${part.id}.mp4` }, body: await readFile(file) });
    const targets: SocialPostTarget[] = networks.map((n) => {
      const c = copies.get(n)!;
      const options: Record<string, string> = { partId: part.id };
      if (n === "youtube") Object.assign(options, { title: c.title.slice(0, 90), categoryId: "27", privacy: "public" });
      if (n === "tiktok") options.privacy = env.CANAL_CRISTIANO_TIKTOK_PRIVACY || "PUBLIC_TO_EVERYONE";
      return { network: n, accountId: found[n]!.accountId, caption: c.caption, options };
    });
    const created = await post("/social-hub-agent/posts", { agent: AGENT, brand: BRAND, caption: targets[0].caption, mediaKind: "video", mediaUrls: [media.url], targets, publishAt: at });
    ledger.parts[part.id] = { postId: String(created.id), publishAt: at, networks: [...networks], status: created.status };
    await save();
    queued++;
    console.log(`${part.id} -> ${at} (${created.status})`);
    if (created.status === "pending_approval") console.warn(`::warning::${part.id} espera tu aprobación en /social-hub (marca ${BRAND}).`);
  }
  console.log(`Canal cristiano: ${queued} partes ${dry ? "listas para programar" : "programadas"}.`);
}

if (process.argv[1]?.endsWith("canal-cristiano.ts")) main().catch((e) => { console.error(`::error::${String(e?.message || e).slice(0, 400)}`); process.exit(1); });
