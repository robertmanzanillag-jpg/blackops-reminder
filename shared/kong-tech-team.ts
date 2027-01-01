// "Equipo técnico de KONG": pure rules (no network, no AI, $0). The watcher (server/kong-tech-watch.ts)
// measures; this file decides what is an incident, when it is really fixed and what the owner reads.
// Every text is built from stored records: what was not measured is said to be "no medido".
import { z } from "zod";
import { isKongPublishReport, kongReportApproves } from "./kong-publish-report";
import { KONG_PAID_SIGNAL } from "./kong-watch-signals";
import { kongCrewExtras } from "./kong-crew";

export const KONG_TECH_INTERVAL_MS = 30 * 60_000;
export const KONG_TECH_STALE_MS = 2 * 60 * 60_000;
export const KONG_TECH_BOUNDS = { samples: 96, days: 30, versions: 20, evidence: 6, episodes: 10, messages: 120, reports: 14, repairsPerDay: 2, repairsTotal: 100, ready: 10, urgentPerDay: 3 } as const;
/** Two checks further apart than this are not "in a row": what happened in between was not measured. */
export const KONG_TECH_MAX_GAP_MS = 90 * 60_000;
export const KONG_TECH_COOLDOWN_MS = 6 * 60 * 60_000;
const P95_WINDOW = 20;

export type KongTechKind = "caido" | "contenido" | "lento" | "pesado";
export type KongTechSeverity = "critica" | "alta" | "media";
type Target = { id: string; path: string; label: string; affects: string; severity: KongTechSeverity; baseMs: number; baseBytes?: number };
/** Fixed allowlist. Baselines measured on 2026-12-30 (ms to the last byte; bytes uncompressed). `js` = every piece added up. */
export const KONG_TECH_TARGETS: readonly Target[] = [
  { id: "ready", path: "/api/ready", label: "Servidor de KONG", affects: "todos los usuarios", severity: "critica", baseMs: 370 },
  { id: "home", path: "/", label: "Portada", affects: "todos los que abren KONG", severity: "critica", baseMs: 250 },
  { id: "js", path: "(archivos de la app)", label: "Archivos de la app", affects: "todos: sin ellos la pantalla queda en blanco", severity: "critica", baseMs: 300, baseBytes: 6_246_512 },
  { id: "events-page", path: "/events", label: "Página de eventos", affects: "quienes buscan eventos", severity: "alta", baseMs: 250 },
  { id: "map-page", path: "/map", label: "Página del mapa", affects: "quienes usan el mapa", severity: "alta", baseMs: 250 },
  { id: "venues-page", path: "/venues", label: "Página de locales", affects: "quienes buscan locales", severity: "alta", baseMs: 250 },
  { id: "restaurants-page", path: "/restaurants", label: "Página de restaurantes", affects: "quienes buscan restaurantes", severity: "alta", baseMs: 420 },
  { id: "deals", path: "/api/home/deals?market=miami", label: "Ofertas de la portada", affects: "quienes ven la portada", severity: "alta", baseMs: 150, baseBytes: 180_529 },
  { id: "events", path: "/api/events?market=miami&limit=20", label: "Lista de eventos", affects: "quienes buscan eventos", severity: "alta", baseMs: 940, baseBytes: 34_758 },
  { id: "venues", path: "/api/venues?market=miami", label: "Lista de locales", affects: "quienes buscan locales o usan el mapa", severity: "alta", baseMs: 2000, baseBytes: 1_067_429 },
  { id: "restaurants", path: "/api/restaurants?market=miami", label: "Lista de restaurantes", affects: "quienes buscan restaurantes", severity: "alta", baseMs: 1300, baseBytes: 176_452 },
  { id: "promo-tables", path: "/api/promo-tables/active?market=miami", label: "Mesas promocionales", affects: "quienes quieren reservar mesa", severity: "alta", baseMs: 800, baseBytes: 577_437 },
];
const SITE: Target = { id: "site", path: "/", label: "KONG completo", affects: "todos los usuarios", severity: "critica", baseMs: 0 };
export const kongTechTarget = (id: string) => id === SITE.id ? SITE : KONG_TECH_TARGETS.find(target => target.id === id);
export const kongTechLimitMs = (target: Target) => Math.max(target.baseMs * 2, target.baseMs + 1500);
/** The main file is a build artifact (25% growth is news); lists grow with the catalogue (50% + 50 KB). */
export const kongTechLimitBytes = (target: Target) => target.baseBytes ? Math.round(target.id === "js" ? target.baseBytes * 1.25 : target.baseBytes * 1.5 + 51_200) : null;

export type KongTechCheck = { target: string; ok: boolean; ms: number; bytes: number; code: string | null };
/** `skipped`: targets not requested in this pass (KONG was not answering or time ran out). Never counted as failures. */
export type KongTechPass = { at: number; checks: KongTechCheck[]; skipped: string[]; sha: string | null; bootAt?: string | null };

const code = z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/);
const iso = z.string().datetime();
const sample = z.object({ t: z.number(), ok: z.boolean(), ms: z.number(), b: z.number(), c: code.nullable() }).strict();
const targetState = z.object({ samples: z.array(sample).max(KONG_TECH_BOUNDS.samples), fails: z.number(), oks: z.number(), slow: z.number(), heavy: z.number(), light: z.number(), windowFrom: z.number() }).strict();
const change = z.object({ pr: z.number().nullable(), title: z.string().max(160) }).strict();
export type KongTechChange = z.infer<typeof change>;
const learning = z.object({ cause: z.string().max(300), fix: z.string().max(300), test: z.string().max(300), proven: z.boolean() }).strict();
const episode = z.object({ openedAt: iso, closedAt: iso, shaBefore: z.string().nullable(), shaAfter: z.string().nullable(), learning }).strict();
const evidence = z.object({ at: iso, code: code.nullable(), ms: z.number(), bytes: z.number() }).strict();
const repair = z.object({ state: z.string().max(60), key: z.string().max(100).nullable(), sentAt: iso.nullable(), prNumber: z.number().nullable() }).strict();
const incident = z.object({ cause: z.string().max(80), target: z.string(), kind: z.enum(["caido", "contenido", "lento", "pesado"]), severity: z.enum(["critica", "alta", "media"]),
  open: z.boolean(), openedAt: iso, lastSeenAt: iso, unmeasuredGap: z.boolean(), shaBefore: z.string().nullable(), occurrences: z.number().int().positive(),
  evidence: z.array(evidence).max(KONG_TECH_BOUNDS.evidence), repair: repair.nullable(), episodes: z.array(episode).max(KONG_TECH_BOUNDS.episodes) }).strict();
export type KongTechIncident = z.infer<typeof incident>;
const readySchema = z.object({ checkedAt: iso, measured: z.boolean(), reason: z.string().max(200).nullable(), headSha: z.string().nullable(), count: z.number(), changes: z.array(change).max(KONG_TECH_BOUNDS.ready),
  awaitingApproval: z.number().nullable(), awaitingDeployment: z.array(z.string()).max(20) }).strict();
/** Never written: the real `techHealth` belongs to the second watch (shared/kong-watch-health.ts). Kept so stored states stay readable. */
const techHealthSchema = z.object({ generatedAt: iso, windowMinutes: z.number().nonnegative(), requests: z.number().nonnegative().optional(), serverErrors: z.number().nonnegative().optional(),
  clientErrors: z.number().nonnegative().optional(), p95Ms: z.number().nonnegative().nullable().optional(),
  slowRoutes: z.array(z.object({ route: z.string().max(200), p95Ms: z.number().nonnegative(), count: z.number().nonnegative().optional() }).strip()).max(10).optional() }).strip();
const opsSchema = z.object({ checkedAt: iso, ok: z.boolean(), errorCode: z.string().max(60).nullable(), bugs: z.object({ open: z.number(), affectedUsers: z.number(), top: z.array(z.string().max(200)).max(5) }).strict().nullable(),
  techHealth: techHealthSchema.nullable() }).strict();
export type KongTechOps = z.infer<typeof opsSchema>;
const flowSchema = z.object({ checkedAt: iso, canRepair: z.boolean(), blockers: z.array(z.object({ code: z.string().max(60), text: z.string().max(400) }).strict()).max(12),
  journal: z.record(z.number()), sourceTotal: z.number().nullable() }).strict();
export type KongTechFlow = z.infer<typeof flowSchema>;
export type KongTechReady = z.infer<typeof readySchema>;
const legalCheck = z.object({ type: z.string().max(60), status: z.enum(["verificada", "falló", "no verificada"]), detail: z.string().max(300) }).strict();
/** Dated results of every team. A null date means there is no recorded result, never "working". */
const orgSchema = z.object({ checkedAt: iso, kongRead: z.boolean(), briefAt: iso.nullable(), legal: z.array(legalCheck).max(30), legalAt: iso.nullable(),
  areas: z.record(z.object({ resultAt: iso.nullable(), attention: z.array(z.string().max(200)).max(5) }).strict()), repairAt: iso.nullable(), reviewAt: iso.nullable(),
  academy: z.object({ examAt: iso.nullable(), withExam: z.number(), withoutExam: z.array(z.string().max(80)).max(50) }).strict().nullable() }).strict();
export type KongTechOrg = z.infer<typeof orgSchema>;
const message = z.object({ key: z.string().max(200), group: z.string().max(120), kind: z.enum(["diario", "urgente", "resumen"]), state: z.enum(["sending", "sent", "unavailable", "unknown"]), claim: z.string(), at: iso }).strict();
const reportSchema = z.object({ day: z.string(), text: z.string().max(3800), quiet: z.boolean(), builtAt: iso }).strict();
const daySchema = z.object({ day: z.string(), targets: z.record(z.object({ checks: z.number(), fails: z.number(), p50: z.number().nullable(), p95: z.number().nullable() }).strict()) }).strict();
export const kongTechStateSchema = z.object({ version: z.literal(1), lastCheckAt: iso.nullable(), lastPassAt: iso.nullable(), lastSkipped: z.array(z.string()).max(20), sha: z.string().nullable(),
  versions: z.array(z.object({ sha: z.string(), previous: z.string(), seenAt: iso, changes: z.array(change).max(KONG_TECH_BOUNDS.ready).nullable() }).strict()).max(KONG_TECH_BOUNDS.versions),
  siteFails: z.number(), siteOks: z.number(), targets: z.record(targetState), days: z.array(daySchema).max(KONG_TECH_BOUNDS.days), incidents: z.array(incident).max(60),
  ops: opsSchema.nullable(), org: orgSchema.nullable(), flow: flowSchema.nullable(), ready: readySchema.nullable(), messages: z.array(message).max(KONG_TECH_BOUNDS.messages), reports: z.array(reportSchema).max(KONG_TECH_BOUNDS.reports) }).strict();
export type KongTechState = z.infer<typeof kongTechStateSchema>;
export const emptyKongTechState = (): KongTechState => ({ version: 1, lastCheckAt: null, lastPassAt: null, lastSkipped: [], sha: null, versions: [], siteFails: 0, siteOks: 0, targets: {}, days: [], incidents: [], ops: null, org: null, flow: null, ready: null, messages: [], reports: [] });
export const parseKongTechState = (raw: string | null) => raw ? kongTechStateSchema.parse(JSON.parse(raw)) : emptyKongTechState();

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}
export const KONG_TECH_TIME_ZONE = "America/New_York";
const dayFormats = new Map<string, Intl.DateTimeFormat>();
export function kongTechDay(at: number | string, timeZone = KONG_TECH_TIME_ZONE) {
  let format = dayFormats.get(timeZone);
  if (!format) dayFormats.set(timeZone, format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }));
  return format.format(new Date(at));
}
const localHour = (at: number, timeZone: string) => Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(new Date(at)));

/** One pass → new state. Deterministic: same input, same incidents. */
export function applyKongTechPass(previous: KongTechState, pass: KongTechPass, timeZone = KONG_TECH_TIME_ZONE): KongTechState {
  const state = structuredClone(previous), at = new Date(pass.at).toISOString();
  state.lastPassAt = at; state.lastSkipped = pass.skipped.slice(0, 20);
  const shaBefore = state.sha, broken = !!previous.lastPassAt && pass.at - Date.parse(previous.lastPassAt) > KONG_TECH_MAX_GAP_MS;
  if (broken) { state.siteFails = 0; state.siteOks = 0; for (const item of state.incidents) if (item.open) item.unmeasuredGap = true; }
  if (pass.sha && pass.sha !== state.sha) {
    if (state.sha) state.versions = [...state.versions, { sha: pass.sha, previous: state.sha, seenAt: at, changes: null }].slice(-KONG_TECH_BOUNDS.versions);
    state.sha = pass.sha;
  }
  const open = (target: string, kind: KongTechKind, severity: KongTechSeverity, rows: z.infer<typeof evidence>[]) => {
    const cause = `${target}:${kind}`, prior = state.incidents.find(row => row.cause === cause);
    if (prior) {
      if (!prior.open) Object.assign(prior, { open: true, openedAt: rows[0]?.at || at, occurrences: prior.occurrences + 1, evidence: [], repair: null, shaBefore, unmeasuredGap: false });
      prior.lastSeenAt = at; note(prior, rows);
    } else state.incidents.push({ cause, target, kind, severity, open: true, openedAt: rows[0]?.at || at, lastSeenAt: at, unmeasuredGap: false, shaBefore, occurrences: 1, evidence: rows.slice(-2), repair: null, episodes: [] });
  };
  // The first two records (what opened it) never change; the rest are the latest ones.
  const note = (row: KongTechIncident, rows: z.infer<typeof evidence>[]) => {
    const all = [...row.evidence, ...rows.filter(item => !row.evidence.some(seen => seen.at === item.at))];
    row.evidence = all.length <= KONG_TECH_BOUNDS.evidence ? all : [...all.slice(0, 2), ...all.slice(-(KONG_TECH_BOUNDS.evidence - 2))];
  };
  const close = (target: string, kinds: KongTechKind[]) => {
    for (const row of state.incidents) if (row.open && row.target === target && kinds.includes(row.kind)) {
      row.open = false; row.lastSeenAt = at;
      row.episodes = [...row.episodes, { openedAt: row.openedAt, closedAt: at, shaBefore: row.shaBefore, shaAfter: state.sha, learning: learnFromClosure(row, state.sha) }].slice(-KONG_TECH_BOUNDS.episodes);
    }
  };
  const row = (item: z.infer<typeof sample>) => ({ at: new Date(item.t).toISOString(), code: item.c, ms: item.ms, bytes: item.b });

  // KONG as a whole not answering is ONE incident, not twelve.
  const failed = pass.checks.filter(check => !check.ok).length, siteDown = pass.checks.length >= 3 && failed / pass.checks.length >= 0.6;
  if (pass.checks.length) {
    if (siteDown) { state.siteFails++; state.siteOks = 0; } else { state.siteOks++; state.siteFails = 0; }
  }
  for (const check of pass.checks) {
    const target = kongTechTarget(check.target); if (!target || target.id === "site") continue;
    const own = state.targets[target.id] ||= { samples: [], fails: 0, oks: 0, slow: 0, heavy: 0, light: 0, windowFrom: 0 };
    const last = own.samples.at(-1);
    if (last && pass.at - last.t > KONG_TECH_MAX_GAP_MS) Object.assign(own, { fails: 0, oks: 0, slow: 0, heavy: 0, light: 0, windowFrom: last.t });
    own.samples = [...own.samples, { t: pass.at, ok: check.ok, ms: Math.round(check.ms), b: Math.round(check.bytes), c: check.ok ? null : check.code || "UNKNOWN" }].slice(-KONG_TECH_BOUNDS.samples);
    if (!check.ok) {
      own.oks = 0; own.slow = 0;
      if (siteDown) { for (const item of state.incidents) if (item.open && item.target === target.id && ["caido", "contenido"].includes(item.kind)) item.lastSeenAt = at; continue; }
      own.fails++;
      const already = state.incidents.find(item => item.open && item.target === target.id && ["caido", "contenido"].includes(item.kind));
      if (already) { already.lastSeenAt = at; note(already, [row(own.samples.at(-1)!)]); }
      else if (own.fails >= 2) open(target.id, /^(HTTP_|TIMEOUT|CONNECTION)/.test(check.code || "") ? "caido" : "contenido", target.severity, own.samples.filter(item => !item.ok).slice(-2).map(row));
      continue;
    }
    own.fails = 0; own.oks++;
    if (own.oks >= 2) close(target.id, ["caido", "contenido"]);
    const limit = kongTechLimitMs(target), window = own.samples.filter(item => item.ok && item.t > own.windowFrom).slice(-P95_WINDOW);
    const slow = window.filter(item => item.ms > limit), isSlow = check.ms > limit && slow.length >= 2 && percentile(window.map(item => item.ms), 0.95)! > limit;
    own.slow = isSlow ? own.slow + 1 : 0;
    const slowOpen = state.incidents.find(item => item.open && item.cause === `${target.id}:lento`);
    if (slowOpen) {
      if (window.length >= 3 && window.slice(-3).every(item => item.ms <= limit)) { close(target.id, ["lento"]); own.windowFrom = pass.at; own.slow = 0; }
      else if (check.ms > limit) { slowOpen.lastSeenAt = at; note(slowOpen, [row(own.samples.at(-1)!)]); }
    } else if (own.slow >= 2) open(target.id, "lento", "media", slow.slice(-2).map(row));
    const maxBytes = kongTechLimitBytes(target);
    if (maxBytes) {
      if (check.bytes > maxBytes) { own.heavy++; own.light = 0; } else { own.light++; own.heavy = 0; }
      if (own.heavy >= 2) open(target.id, "pesado", "media", own.samples.slice(-1).map(row));
      else if (own.light >= 2) close(target.id, ["pesado"]);
    }
  }
  if (state.siteFails >= 2) {
    // Both failed rounds are the evidence, so the message gives the time of the first one.
    const failed = pass.checks.find(check => !check.ok), rounds = failed ? state.targets[failed.target]?.samples.slice(-2).filter(item => !item.ok).map(row) ?? [] : [];
    open("site", "caido", "critica", rounds.length ? rounds : [{ at, code: failed?.code || "UNKNOWN", ms: Math.round(failed?.ms ?? 0), bytes: Math.round(failed?.bytes ?? 0) }]);
  }
  else if (state.siteOks >= 2) close("site", ["caido"]);

  const day = kongTechDay(pass.at, timeZone), targets: KongTechState["days"][number]["targets"] = {};
  for (const [id, own] of Object.entries(state.targets)) {
    const today = own.samples.filter(item => kongTechDay(item.t, timeZone) === day), good = today.filter(item => item.ok).map(item => item.ms);
    if (today.length) targets[id] = { checks: today.length, fails: today.length - good.length, p50: percentile(good, 0.5), p95: percentile(good, 0.95) };
  }
  state.days = [...state.days.filter(item => item.day !== day), { day, targets }].slice(-KONG_TECH_BOUNDS.days);
  return state;
}

/** What a closure proves. A cause is "proven" only by the verified repair chain; never by coincidence. */
export function learnFromClosure(row: Pick<KongTechIncident, "shaBefore" | "repair">, shaAfter: string | null): z.infer<typeof learning> {
  const changed = !!row.shaBefore && !!shaAfter && row.shaBefore !== shaAfter;
  if (row.repair?.state === "verified" && row.repair.prNumber) return { cause: `La corregida en el cambio #${row.repair.prNumber}`, fix: `Cambio #${row.repair.prNumber}, verificado en producción`, test: `Prueba de regresión de la reparación ${row.repair.key?.slice(0, 24) || ""}`, proven: true };
  return { cause: "Sin demostrar", fix: changed ? `Se recuperó después de publicar la versión ${shaAfter!.slice(0, 7)}; no está demostrado que esa versión lo arreglara` : "Se recuperó sin una publicación nueva registrada",
    test: "Dos o más revisiones seguidas en verde; sin prueba de regresión propia", proven: false };
}

const rank: Record<KongTechSeverity, number> = { critica: 1, alta: 2, media: 3 };
/** 1 = first. A cause that comes back moves up one place per recurrence. */
export const kongTechPriority = (row: Pick<KongTechIncident, "severity" | "occurrences">) => Math.max(1, rank[row.severity] - (row.occurrences - 1));
export const openKongTechIncidents = (state: KongTechState) => state.incidents.filter(row => row.open).sort((a, b) => kongTechPriority(a) - kongTechPriority(b) || a.openedAt.localeCompare(b.openedAt));

const seconds = (ms: number) => `${(ms / 1000).toFixed(ms < 9950 ? 1 : 0).replace(".", ",")} s`;
const size = (bytes: number) => bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1).replace(".", ",")} MB` : `${Math.round(bytes / 1024)} KB`;
const CODE: Record<string, string> = { TIMEOUT: "no respondió a tiempo", CONNECTION: "no se pudo conectar", NOT_JSON: "respondió algo que no son datos", BAD_SHAPE: "los datos llegaron con otra forma", EMPTY: "la lista llegó vacía",
  NOT_READY: "el servidor dice que no está listo", TOO_LARGE: "la respuesta es demasiado grande", SHELL_BROKEN: "la página no trae la app", JS_MISSING: "falta uno de los archivos de la app" };
export const kongTechCodeText = (value: string | null) => !value ? "respondió" : CODE[value] || (value.startsWith("HTTP_") ? `respondió con error ${value.slice(5)}` : "falló sin causa identificada");
export function describeKongTechIncident(row: KongTechIncident): string {
  const target = kongTechTarget(row.target), last = row.evidence.at(-1), again = row.occurrences > 1 ? ` Es la ${row.occurrences}.ª vez.` : "";
  const what = row.kind === "lento" ? `va lento (${last ? seconds(last.ms) : "sin dato"}; lo normal es ${seconds(target?.baseMs || 0)})`
    : row.kind === "pesado" ? `pesa demasiado (${last ? size(last.bytes) : "sin dato"}; antes ${size(target?.baseBytes || 0)})` : kongTechCodeText(last?.code || null);
  return `${target?.label || row.target}: ${what}. Afecta a ${target?.affects || "usuarios"}.${again}`;
}
const REPAIR: Record<string, string> = { person_only: "la tiene que hacer una persona: esa parte del código (accesos, dinero, premios o arranque) nunca va al reparador automático", queued: "en cola de reparación", blocked_insufficient_evidence: "lo tiene que ver una persona: la vigilancia ve el fallo desde fuera y KONG no registró en qué parte del código está", blocked_handoff_capacity: "esperando turno (máximo 3 a la vez)",
  blocked_no_github: "frenada: sin acceso confirmado a GitHub", blocked_operational_condition: "no es un fallo de código", handoff_created: "entregada al reparador", maker_claimed: "el reparador la tomó", maker_running: "reparando",
  maker_failed: "el reparador no pudo", maker_unknown: "resultado sin confirmar", held_stale_base: "frenada: el código cambió", awaiting_checker: "esperando pruebas", awaiting_independent_review: "en revisión independiente", awaiting_qareview: "esperando pruebas de la app",
  awaiting_deployment: "lista: falta que publiques", merged_unconfirmed: "fusionada; no sé si ya está publicada", not_pending: "fusionada y ya no está entre lo pendiente de publicar; falta comprobar que lo arregló", journal_limit: "sin enviar: el registro de reparaciones llegó a su límite para el vigilante", verified: "arreglada y comprobada", came_back: "se arregló y se comprobó, pero volvió a fallar: lo tiene que ver una persona", superseded_old_branch: "anulada: era para una copia antigua del código", superseded_unclaimed: "reemplazada por un intento sobre el código actual", dispatch_unknown: "entrega sin confirmar", owner_only: "no es una reparación de código: necesita revisar el servidor o publicar", daily_limit: "esperando a mañana (límite diario)" };
export const kongTechRepairText = (state: string | null | undefined) => state ? REPAIR[state] || state : "sin enviar a reparación";

/** Latest 24 h against the 24 h before. Needs 6 good checks on each side; otherwise it is not claimed. */
export function kongTechTrend(state: KongTechState, id: string, now: number): "mejor" | "igual" | "peor" | null {
  const good = (state.targets[id]?.samples || []).filter(item => item.ok), last = good.filter(item => now - item.t <= 86_400_000).map(item => item.ms), before = good.filter(item => now - item.t > 86_400_000 && now - item.t <= 172_800_000).map(item => item.ms);
  if (last.length < 6 || before.length < 6) return null;
  const a = percentile(last, 0.5)!, b = percentile(before, 0.5)!;
  return a > b * 1.25 && a - b > 100 ? "peor" : a < b * 0.8 && b - a > 100 ? "mejor" : "igual";
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** Titles are written by whoever opens a pull request: messages carry only numbers and fixed words. */
const changeText = (rows: KongTechChange[]) => { const numbers = rows.flatMap(row => row.pr ? [`#${row.pr}`] : []).slice(0, 5); return numbers.length ? `Cambios ${numbers.join(", ")}` : "Cambios sin número"; };
const clock = (value: string | number) => new Date(value).toLocaleString("es", { timeZone: KONG_TECH_TIME_ZONE, dateStyle: "short", timeStyle: "short" });
/** Only what was observed. The latest check decides whether it is still failing. */
const stillSeen = (state: KongTechState, row: KongTechIncident) => row.lastSeenAt === state.lastPassAt;
const seenText = (row: KongTechIncident) => `Visto por primera vez: ${clock(row.openedAt)}. Última vez que falló: ${clock(row.lastSeenAt)}${row.unmeasuredGap ? ". Entre esas horas hubo ratos sin revisar" : ""} (hora de Miami).`;
/** Nobody signs in or pays here; payments and the other cities have their own watches, and each is named until it measures. */
export function kongTechOutside(measured: { payments?: "all" | "some" | null; cities?: boolean } = {}): string {
  const names = [measured.payments === "all" ? "" : measured.payments === "some" ? "parte de los pagos" : "pagos", "inicio de sesión", measured.cities ? "" : "ciudades distintas de Miami"].filter(Boolean), last = names.pop()!, text = names.length ? `${names.join(", ")} ${last.startsWith("i") ? "e" : "y"} ${last}` : last;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
export const KONG_TECH_ONLY_MIAMI = kongTechOutside();
/** What the watcher cannot see. Shown in the panel and in the report. */
export function kongTechNotMeasured(state: KongTechState): string[] {
  return [
    ...(state.ops?.techHealth ? [] : ["Lo que pasa dentro del teléfono de cada usuario (KONG todavía no envía su resumen de salud)"]),
    ...(state.ops?.bugs ? [] : ["Los errores que registra KONG"]),
    ...(state.ready?.measured ? [] : [`Los cambios listos sin publicar${state.ready?.reason ? ` (${state.ready.reason})` : ""}`]),
    "Que cada pantalla se dibuje bien: solo se comprueba que la app y sus datos llegan",
    KONG_TECH_ONLY_MIAMI,
    ...state.lastSkipped.map(id => kongTechTarget(id)?.label || id).slice(0, 12).map(label => `${label} (no se pudo comprobar en la última revisión)`),
  ];
}

/** Always about the day of `now`: a past day is only told by the report stored during that day. */
export function buildKongTechReport(state: KongTechState, now: number, timeZone = KONG_TECH_TIME_ZONE, nightly = false) {
  const day = kongTechDay(now, timeZone), on = (value: string) => kongTechDay(value, timeZone) === day, totals = Object.values(state.days.find(item => item.day === day)?.targets || {});
  const checks = totals.reduce((sum, item) => sum + item.checks, 0), fails = totals.reduce((sum, item) => sum + item.fails, 0);
  const open = openKongTechIncidents(state), closed = state.incidents.flatMap(row => row.episodes.filter(item => on(item.closedAt)).map(item => ({ row, item })));
  const versions = state.versions.filter(item => on(item.seenAt)), ready = state.ready;
  const readyCount = (ready?.measured ? ready.count : 0) + (ready?.awaitingApproval || 0) + (ready?.awaitingDeployment.length || 0);
  const quiet = !open.length && !closed.length && !versions.length && !readyCount;
  const date = new Intl.DateTimeFormat("es", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
  const lines = [`KONG · Informe del ${date}`, "",
    checks ? `Revisiones: ${plural(checks, "comprobación", "comprobaciones")}, ${fails ? plural(fails, "falló", "fallaron") : "todas bien"}.` : "Revisiones: hoy no se hizo ninguna; no sé cómo estuvo KONG.",
    checks && state.lastPassAt ? `Datos hasta: ${clock(state.lastPassAt)}.` : null,
    open.length ? "Sigue abierto:" : checks ? "No hay fallos abiertos." : null,
    ...open.slice(0, 8).map(row => `- ${describeKongTechIncident(row)}${stillSeen(state, row) ? "" : " En la última revisión no se volvió a ver; falta confirmarlo."} Reparación: ${kongTechRepairText(row.repair?.state)}.`),
    ...(closed.length ? ["Recuperado hoy:", ...closed.slice(0, 8).map(({ row, item }) => `- ${kongTechTarget(row.target)?.label || row.target} (${row.kind}). ${item.learning.fix}.`)] : []),
    versions.length ? `KONG se publicó ${plural(versions.length, "vez", "veces")}:` : "No se detectó ninguna publicación nueva de KONG.",
    ...versions.slice(-5).map(item => `- Versión ${item.sha.slice(0, 7)}: ${item.changes?.length ? changeText(item.changes) : "detalle no medido"}`),
    // The nightly report says this first and with the tests of each change (shared/kong-publish-report.ts).
    nightly ? null : ready?.measured ? ready.count ? `Listo y sin publicar: ${plural(ready.count, "cambio", "cambios")}. ${changeText(ready.changes)}. Tú decides cuándo publicar.` : "No hay cambios pendientes de publicar." : "Cambios listos sin publicar: no medido.",
    ready?.awaitingApproval ? `Esperan tu aprobación: ${ready.awaitingApproval}.` : null,
    state.ops?.bugs ? `Errores abiertos que registra KONG: ${state.ops.bugs.open}${state.ops.bugs.open ? ` (${plural(state.ops.bugs.affectedUsers, "usuario afectado", "usuarios afectados")} en total, puede repetirse alguno)` : ""}.` : "Errores que registra KONG: no medido.",
    state.flow ? state.flow.canRepair ? "Reparación automática: disponible." : nightly ? "Reparación automática: frenada (el motivo está en la oficina)." : `Reparación automática: frenada. ${state.flow.blockers[0]?.text || ""}` : "Reparación automática: no medido.",
  ].filter((line): line is string => line !== null);
  return { day, quiet, builtAt: new Date(now).toISOString(), text: lines.join("\n").slice(0, 3800) };
}

/** The day whose report is due now (from 22:00 local; until 09:00 the previous day can still go out). */
export function kongTechReportDue(now: number, timeZone = KONG_TECH_TIME_ZONE): string | null {
  const hour = localHour(now, timeZone);
  return hour >= 22 ? kongTechDay(now, timeZone) : hour < 9 ? kongTechDay(Date.parse(`${kongTechDay(now, timeZone)}T12:00:00Z`) - 86_400_000, "UTC") : null;
}

/** May a repair reviewed at `since` stay quiet? Yes when a report that went out later names it, or while the last report that
 * went out is one that names approvals and the next one has not had its chance yet. In doubt, no: it is told on its own. */
export function kongNightlyHolds(state: KongTechState, pr: number, since: number, now: number): boolean {
  const out = state.messages.filter(row => row.kind === "diario" && row.state === "sent").map(row => ({ at: Date.parse(row.at), text: state.reports.find(report => `diario:${report.day}` === row.key)?.text ?? "" })).sort((a, b) => b.at - a.at);
  if (out.some(row => row.at >= since && kongReportApproves(row.text, pr))) return true;
  return !!out[0] && isKongPublishReport(out[0].text) && now - out[0].at < 36 * 3_600_000 && now - since < 36 * 3_600_000;
}

/** `key` is said once; `group` shares a cooldown, so a cause that comes and goes cannot repeat itself. */
/** `now` skips the cooldown of its group (a private door that was not open before). */
export type KongTechNotice = { key: string; group: string; text: string; now?: boolean };
/** Urgent: KONG broken for everybody, or something only Robert can publish while users are affected. Only failures seen in the latest check. */
/** Without events, venues and promo tables KONG opens but is of no use: together they are an emergency, one by one they are not. */
const LISTS = ["events", "venues", "promo-tables"];
function listsDown(state: KongTechState) {
  const rows = LISTS.map(id => state.incidents.find(row => row.open && row.target === id && (row.kind === "caido" || row.kind === "contenido")));
  return rows.every(Boolean) ? { rows: rows as KongTechIncident[], key: `critico:listas:${rows.map(row => row!.occurrences).join(".")}` } : null;
}
/** `onlyCritical`: the rest waits for the nightly report. */
export function kongTechUrgent(state: KongTechState, onlyCritical = false): KongTechNotice[] {
  const open = openKongTechIncidents(state).filter(row => stillSeen(state, row) && (!onlyCritical || row.severity === "critica")), hurting = open.filter(row => row.severity !== "media");
  const out = open.filter(row => row.severity === "critica").map(row => ({ key: `critico:${row.cause}:${row.occurrences}`, group: `critico:${row.cause}`,
    text: `KONG · URGENTE\n${describeKongTechIncident(row)}\n${seenText(row)}\nReparación: ${kongTechRepairText(row.repair?.state)}.` }));
  const lists = listsDown(state), last = lists && [...lists.rows].sort((a, b) => b.openedAt.localeCompare(a.openedAt))[0];
  if (lists && last && lists.rows.every(row => stillSeen(state, row))) out.unshift({ key: lists.key, group: "critico:listas", text: `KONG · URGENTE\nFallan a la vez los eventos, los locales y las mesas promocionales: así KONG no le sirve a nadie.\nFallan los tres desde: ${clock(last.openedAt)} (hora de Miami).\nReparación: ${kongTechRepairText(last.repair?.state)}.` });
  const fixed = open.filter(row => row.repair?.state === "awaiting_deployment");
  for (const row of fixed) out.push({ key: `publicar:${row.cause}:${row.occurrences}`, group: `publicar:${row.cause}`,
    text: `KONG · Hay que publicar\n${describeKongTechIncident(row)}\nEl arreglo${row.repair?.prNumber ? ` (#${row.repair.prNumber})` : ""} ya pasó sus revisiones. Falta que tú publiques KONG.` });
  if (!onlyCritical && hurting.length && !fixed.length && state.ready?.measured && state.ready.count) out.push({ key: `pendiente:${hurting[0].cause}:${hurting[0].occurrences}`, group: "pendiente",
    text: `KONG · Hay cambios sin publicar y algo está fallando\n${describeKongTechIncident(hurting[0])}\nSin publicar: ${plural(state.ready.count, "cambio", "cambios")}. ${changeText(state.ready.changes)}.\nNo está demostrado que esos cambios lo arreglen. Tú decides si publicar.` });
  return out;
}

type Message = KongTechState["messages"][number];
/** Same cause the watcher uses when nothing in KONG answers. */
export const KONG_TECH_OUTAGE_GROUP = "critico:site:caido";
const OWN_PLACE = [KONG_TECH_OUTAGE_GROUP, "seguridad:abierta", `v2:${KONG_PAID_SIGNAL}`];
/** At most `urgentPerDay` urgent messages a day, then ONE summary, then silence until tomorrow. */
export function nextKongTechNotice(state: KongTechState, notices: KongTechNotice[], now: number, extra?: string[]): (KongTechNotice & { kind: "urgente" | "resumen" }) | null {
  const retry = (row: Message) => row.state === "unavailable" && now - Date.parse(row.at) >= 60 * 60_000, day = kongTechDay(now);
  const pending = notices.filter(item => {
    const same = state.messages.find(row => row.key === item.key);
    if (same) return retry(same);
    return item.now || !state.messages.some(row => row.group === item.group && row.state !== "unavailable" && now - Date.parse(row.at) < KONG_TECH_COOLDOWN_MS);
  });
  if (!pending.length) return null;
  // A message with no available channel was not delivered; anything else counts, also an unconfirmed one.
  // A full outage is always announced: it has its own place outside the daily maximum, once per episode.
  // So is a private door left open (shared/kong-watch-view.ts), and somebody who paid and has no ticket.
  const outage = pending.find(item => OWN_PLACE.includes(item.group));
  if (outage) return { ...outage, kind: "urgente" };
  const used = state.messages.filter(row => row.kind === "urgente" && !OWN_PLACE.includes(row.group) && row.state !== "unavailable" && kongTechDay(row.at) === day).length;
  if (used < KONG_TECH_BOUNDS.urgentPerDay) return { ...pending[0], kind: "urgente" };
  const key = `resumen:${day}`, same = state.messages.find(row => row.key === key);
  if (same && !retry(same)) return null;
  const open = [...(extra ?? []), ...openKongTechIncidents(state).filter(row => stillSeen(state, row)).map(describeKongTechIncident)];
  return { key, group: "resumen", kind: "resumen", text: `KONG · Resumen: llegué al máximo de ${KONG_TECH_BOUNDS.urgentPerDay} avisos urgentes por hoy\n${open.length ? `En la última revisión siguen fallando:\n${open.slice(0, 5).map(text => `- ${text}`).join("\n")}` : "En la última revisión no se vio ninguno de esos fallos."}\nHoy no mando más avisos urgentes, salvo que KONG se caiga entero${extra ? " o quede abierto algo privado" : ""}. El detalle está en la oficina.` };
}
/** Bounded, but a message about an incident that is still open is never forgotten (it would be sent again). */
export function keepKongTechMessages(state: KongTechState, now: number): Message[] {
  const open = new Set(state.incidents.filter(row => row.open).flatMap(row => ["critico", "publicar", "pendiente"].map(kind => `${kind}:${row.cause}:${row.occurrences}`))), lists = listsDown(state); if (lists) open.add(lists.key);
  const keep = [...state.messages.filter(row => !open.has(row.key) && now - Date.parse(row.at) < 3 * 86_400_000), ...state.messages.filter(row => open.has(row.key))], room = Math.max(0, KONG_TECH_BOUNDS.messages - keep.length);
  const old = state.messages.filter(row => !keep.includes(row));
  return [...(room ? old.slice(-room) : []), ...keep].slice(-KONG_TECH_BOUNDS.messages);
}

const KONG_AREAS: Record<string, string[]> = {
  datos: ["venue_deals", "city_operations", "scrapers"],
  confianza: ["customer_operations", "legal_security_compliance", "legal_audit"],
  crecimiento: ["growth_analytics", "finance_risk", "promoters_partnerships", "social_content", "omnichannel_outreach", "creative_insights"],
};
export const KONG_LEGAL_CHECKS: Record<string, string> = { privacy_policy: "Política de privacidad", terms_of_service: "Términos de servicio", cookie_policy: "Política de cookies", gdpr_compliance: "Exportar y borrar datos de usuarios",
  data_retention: "Tiempo que se guardan los datos", user_consent: "Consentimiento de usuarios", payment_compliance: "Pagos", contracts_freshness: "Documentos legales al día", tax_compliance: "Datos fiscales",
  accessibility_wcag: "Accesibilidad", data_encryption: "Cifrado de datos", incident_response: "Respuesta a incidentes" };
type SnapshotAgent = { id: string; state: string; lastRunAt: string | null; blocker: string | null; issues: string[] };
/** KONG only names the checks that FAILED. Silence about a check is "no verificada", never a pass. */
export function readKongLegalChecks(agents: SnapshotAgent[], now: number, reported?: Array<{ checkType: string; passed: boolean; ranAt: string }> | null): z.infer<typeof legalCheck>[] {
  const audit = agents.find(agent => agent.id === "legal_audit"), fresh = !!audit?.lastRunAt && now - Date.parse(audit.lastRunAt) <= 36 * 3_600_000;
  return Object.keys(KONG_LEGAL_CHECKS).map(type => {
    const own = reported?.find(row => row.checkType === type);
    if (own?.passed && now - Date.parse(own.ranAt) <= 36 * 3_600_000) return { type, status: "verificada" as const, detail: "La revisión automática de KONG pasó. No es una opinión legal." };
    const issue = fresh ? audit!.issues.find(row => row.startsWith(`${type}: `))?.slice(type.length + 2) : undefined;
    if (issue && !/^No se pudo verificar/.test(issue)) return { type, status: "falló" as const, detail: issue.slice(0, 300) };
    return { type, status: "no verificada" as const, detail: issue || (fresh ? "KONG solo informa las que fallan; no confirma que esta se haya revisado." : "No hay una revisión reciente.") };
  });
}
export function readKongAreas(agents: SnapshotAgent[]): KongTechOrg["areas"] {
  return Object.fromEntries(Object.entries(KONG_AREAS).map(([area, ids]) => {
    const own = agents.filter(agent => ids.includes(agent.id)), done = own.filter(agent => agent.state === "healthy" && !agent.blocker && agent.lastRunAt).map(agent => new Date(agent.lastRunAt!).toISOString()).sort();
    return [area, { resultAt: done.at(-1) ?? null, attention: own.filter(agent => agent.blocker || ["attention", "stale"].includes(agent.state)).map(agent => (agent.blocker || "Sin resultado a tiempo").slice(0, 200)).slice(0, 5) }];
  }));
}
/** The eight visible teams. "trabajando" needs a dated real result inside its window; nothing else counts. */
export function buildKongTeams(state: KongTechState, now: number) {
  const org = state.org, open = openKongTechIncidents(state), slow = open.filter(row => ["lento", "pesado"].includes(row.kind)).length, failed = (org?.legal || []).filter(row => row.status === "falló").length;
  const team = (id: string, name: string, measured: boolean, resultAt: string | null, hours: number, notes: string[]) => {
    const recent = !!resultAt && now - Date.parse(resultAt) >= -60_000 && now - Date.parse(resultAt) <= hours * 3_600_000;
    return { id, name, state: !measured ? "no medido" as const : recent ? "trabajando" as const : "sin resultado reciente" as const, resultAt, attention: notes.length > 0, notes: notes.slice(0, 4) };
  };
  const area = (key: string) => org?.areas[key] || { resultAt: null, attention: [] }, exams = org?.academy;
  return [
    team("direccion", "Dirección", !!org?.kongRead, org?.briefAt ?? null, 26, []),
    team("vigilancia", "Vigilancia técnica", true, state.lastPassAt, 2, [...(open.length - slow ? [`${plural(open.length - slow, "fallo abierto", "fallos abiertos")}`] : []), ...(slow ? [plural(slow, "parte lenta o pesada", "partes lentas o pesadas")] : [])]),
    team("reparacion", "Reparación", !!state.flow, org?.repairAt ?? null, 72, state.flow && !state.flow.canRepair ? state.flow.blockers.map(item => item.text) : []),
    team("revision", "Revisión independiente", !!org, org?.reviewAt ?? null, 72, []),
    team("datos", "Datos y locales", !!org?.kongRead, area("datos").resultAt, 26, area("datos").attention),
    team("confianza", "Confianza, soporte y legal", !!org?.kongRead, area("confianza").resultAt, 36, [...(failed ? [plural(failed, "comprobación legal falló", "comprobaciones legales fallaron")] : []), ...area("confianza").attention]),
    team("crecimiento", "Crecimiento y finanzas", !!org?.kongRead, area("crecimiento").resultAt, 26, area("crecimiento").attention),
    team("academia", "Academia", !!exams, exams?.examAt ?? null, 72, exams?.withoutExam.length ? [`${plural(exams.withoutExam.length, "graduado", "graduados")} sin examen: ${exams.withoutExam.slice(0, 7).join(", ")}`] : []),
  ];
}

/** What the office panel shows. Null until the watcher has run at least once. */
export function kongTechView(state: KongTechState, now: number) {
  if (!state.lastPassAt) return null;
  const age = now - Date.parse(state.lastPassAt), stale = age > KONG_TECH_STALE_MS, open = openKongTechIncidents(state);
  return {
    checkedAt: state.lastPassAt, stale, version: state.sha?.slice(0, 7) || null,
    teams: buildKongTeams(state, now),
    legal: state.org?.legal || [], academy: state.org?.academy || null,
    open: open.map(row => ({ cause: row.cause, severity: row.severity, priority: kongTechPriority(row), text: describeKongTechIncident(row), since: row.openedAt, seen: seenText(row), confirmed: stillSeen(state, row), repair: kongTechRepairText(row.repair?.state), prNumber: row.repair?.prNumber ?? null })),
    targets: KONG_TECH_TARGETS.map(target => { const last = state.targets[target.id]?.samples.at(-1), today = state.days.at(-1)?.targets[target.id];
      return { id: target.id, label: target.label, ok: last?.ok ?? null, ms: last?.ok ? last.ms : null, bytes: last?.ok && target.baseBytes ? last.b : null, detail: last && !last.ok ? kongTechCodeText(last.c) : null, p95: today?.p95 ?? null, trend: kongTechTrend(state, target.id, now) }; }),
    recovered: state.incidents.flatMap(row => row.episodes.map(item => ({ id: row.cause, label: kongTechTarget(row.target)?.label || row.target, kind: row.kind, times: row.occurrences, closedAt: item.closedAt, ...item.learning }))).sort((a, b) => b.closedAt.localeCompare(a.closedAt)).slice(0, 10),
    ready: state.ready, flow: state.flow, bugs: state.ops?.bugs || null, techHealth: state.ops?.techHealth || null, notMeasured: kongTechNotMeasured(state), report: state.reports.at(-1) || null,
    crew: kongCrewExtras(state),
  };
}
export type KongTechView = NonNullable<ReturnType<typeof kongTechView>>;
