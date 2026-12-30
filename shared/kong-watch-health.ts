// KONG's own health summary (`techHealth` in the operations snapshot). KONG's free text never leaves this file:
// alert keys become fixed words and routes are accepted only in their normalised form.
import { z } from "zod";
import type { KongWatchSignal } from "./kong-watch-alerts";

const count = z.number().finite().nonnegative(), iso = z.string().datetime({ offset: true });
export const kongTechHealthSchema = z.object({
  generatedAt: iso, status: z.string().max(60),
  lastHour: z.object({ measured: z.boolean(), minutesMeasured: count.nullish(), requests: count.nullish(), errors5xx: count.nullish(), errorRatePct: count.nullish(), p95Ms: count.nullish() }).strip(),
  topRoutes: z.array(z.object({ route: z.string().max(300), errors5xx: count, requests: count, p95Ms: count.nullish() }).strip()).max(20).catch([]).default([]),
  alerts: z.array(z.object({ key: z.string().max(300), severity: z.string().max(40) }).strip()).max(50).catch([]).default([]),
  restartsLastHour: count.nullish(), dbWaitingMax: count.nullish(),
}).strip();
export type KongTechHealth = z.infer<typeof kongTechHealthSchema>;

const LABELS: Record<string, string> = { "error-rate": "muchos errores a la vez", "route-errors": "una parte de la app falla", p95: "la app va lenta", "route-slow": "una parte de la app va lenta", "restart-loop": "el servidor se reinicia sin parar",
  "db-pool": "faltan conexiones a la base de datos", "event-loop": "el servidor se congela por momentos", memory: "el servidor usa casi toda su memoria", "stripe-webhook": "fallan los avisos de pago de Stripe", uncaught: "fallos graves del servidor",
  client: "un error se repite en los teléfonos", screen: "una pantalla no abre" };
export const kongAlertLabel = (key: string) => Object.hasOwn(LABELS, key.split(":")[0]) ? LABELS[key.split(":")[0]] : "otro aviso interno";
const isUrgent = (severity: string) => /^(urgent|urgente|critical|critica|crítica|high|alta)$/i.test(severity.trim());
/** Only KONG's own API routes with their parameters already removed. No dots: a message must never carry a link. */
export const kongRouteName = (route: string) => /^(?:(?:GET|POST|PUT|PATCH|DELETE) )?\/api\/[a-z0-9_:*/-]{1,100}$/i.test(route) ? route : "una ruta sin nombre";

const routeRow = z.object({ route: z.string().max(130), errors5xx: count, requests: count, p95Ms: count.nullable() }).strict();
export const kongHealthStateSchema = z.object({ checkedAt: z.string(), measured: z.boolean(), minutes: count.nullable(), requests: count.nullable(), errors: count.nullable(), ratePct: count.nullable(), p95Ms: count.nullable(), routes: z.array(routeRow).max(5),
  labels: z.array(z.string().max(80)).max(10), restarts: count.nullable(), dbWaiting: count.nullable(), warming: z.boolean(),
  /** What the last hour already held when the first ten minutes of this start were over. */
  start: z.object({ bootAt: z.string(), requests: count, errors: count, labels: z.array(z.string().max(80)).max(10) }).strict().nullable() }).strict();
export type KongHealthState = z.infer<typeof kongHealthStateSchema>;

export const KONG_WARMUP_MS = 10 * 60_000;
const HOUR = 60 * 60_000, FRESH_MS = 30 * 60_000;
const percent = (value: number) => `${(Math.round(value * 10) / 10).toString().replace(".", ",")} %`;
export function readKongHealth(raw: KongTechHealth | null, previous: KongHealthState | null, bootAt: string | null, now: number): { state: KongHealthState | null; signals: KongWatchSignal[] } {
  const age = raw ? now - Date.parse(raw.generatedAt) : NaN;
  if (!raw || !(age >= -60_000 && age <= FRESH_MS)) return { state: null, signals: [] };
  const hour = raw.lastHour, uptime = bootAt ? now - Date.parse(bootAt) : null, warming = uptime !== null && uptime < KONG_WARMUP_MS;
  const urgent = [...new Set(raw.alerts.filter(row => isUrgent(row.severity)).map(row => kongAlertLabel(row.key)))].slice(0, 10);
  const measured = hour.measured && hour.requests != null && hour.errors5xx != null, requests = hour.requests ?? 0, errors = hour.errors5xx ?? 0;
  // KONG's figures cover a whole hour, so the noise of a start stays in them long after it ended. Until it has left the
  // window, only what appeared AFTER the tenth minute counts. Without knowing the start time nothing is judged.
  const settled = uptime !== null && uptime >= HOUR + KONG_WARMUP_MS, sameStart = !!previous?.start && previous.start.bootAt === bootAt;
  const start = warming || settled || !bootAt || !measured ? null : sameStart ? previous!.start : { bootAt, requests, errors, labels: urgent };
  const base = settled ? { requests: 0, errors: 0, labels: [] as string[] } : sameStart ? previous!.start : null;
  const judge = !!base && measured, newErrors = judge ? Math.max(0, errors - base!.errors) : 0, newRequests = judge ? Math.max(0, requests - base!.requests) : 0, rate = newRequests ? newErrors / newRequests * 100 : 0;
  const newLabels = base ? urgent.filter(label => !base.labels.includes(label)) : [];
  const verdict = (known: boolean, bad: boolean, canClear = true) => !known ? "unknown" as const : bad ? "bad" as const : canClear ? "ok" as const : "unknown" as const;
  const worst = raw.topRoutes.filter(row => row.errors5xx >= 5).sort((a, b) => b.errors5xx - a.errors5xx).slice(0, 3).map(row => kongRouteName(row.route));
  // KONG keeps figures across restarts, so before minute 70 the hour is also losing old ones: a high difference
  // proves new errors, a low one proves nothing and never closes an alert.
  const signals: KongWatchSignal[] = [
    { id: "interno:errores", verdict: verdict(judge, newErrors >= 5 && rate >= 2, settled), severity: newErrors >= 50 && rate >= 20 ? "critica" : newErrors >= 20 || rate >= 10 ? "alta" : "media",
      text: `KONG falla por dentro: ${newErrors} de ${newRequests} peticiones dieron error (${percent(rate)}).${worst.length ? ` Donde más: ${worst.join(", ")}.` : ""}` },
    { id: "interno:lento", verdict: verdict(settled && measured && hour.p95Ms != null && requests >= 50, (hour.p95Ms ?? 0) > 3000), severity: "media", text: `KONG va lento por dentro: 1 de cada 20 peticiones tarda ${percent((hour.p95Ms ?? 0) / 1000).replace(" %", "")} s o más.` },
    { id: "interno:reinicios", verdict: verdict(raw.restartsLastHour != null && !warming && uptime !== null, (raw.restartsLastHour ?? 0) >= 4), severity: "alta", text: `El servidor de KONG arrancó ${raw.restartsLastHour ?? 0} veces en una hora. Puede ser por publicar varias veces seguidas o porque se está cayendo.` },
    { id: "interno:base", verdict: verdict(settled && raw.dbWaitingMax != null, (raw.dbWaitingMax ?? 0) >= 5), severity: "alta", text: `Hasta ${raw.dbWaitingMax ?? 0} peticiones esperaron turno para usar la base de datos.` },
    { id: "interno:avisos", verdict: verdict(!!base, newLabels.length > 0, settled), severity: "alta", text: `KONG avisa por dentro: ${newLabels.join("; ")}.` },
  ];
  return { signals, state: { checkedAt: raw.generatedAt, measured, minutes: hour.minutesMeasured ?? null, requests: hour.requests ?? null, errors: hour.errors5xx ?? null, ratePct: hour.errorRatePct ?? null, p95Ms: hour.p95Ms ?? null,
    routes: raw.topRoutes.slice(0, 5).map(row => ({ route: kongRouteName(row.route), errors5xx: row.errors5xx, requests: row.requests, p95Ms: row.p95Ms ?? null })), labels: urgent, restarts: raw.restartsLastHour ?? null, dbWaiting: raw.dbWaitingMax ?? null, warming, start } };
}
