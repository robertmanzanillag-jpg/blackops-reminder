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
  /** Not read here: shared/kong-watch-signals.ts checks every part of it. */ signals: z.unknown().optional(),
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
  labels: z.array(z.string().max(80)).max(10), restarts: count.nullable(), dbWaiting: count.nullable(), judged: z.boolean() }).strict();
export type KongHealthState = z.infer<typeof kongHealthStateSchema>;

export const KONG_WARMUP_MS = 10 * 60_000;
const HOUR = 60 * 60_000, FRESH_MS = 30 * 60_000;
const decimal = (value: number) => (Math.round(value * 10) / 10).toString().replace(".", ","), percent = (value: number) => `${decimal(value)} %`;
export function readKongHealth(raw: KongTechHealth | null, bootAt: string | null, now: number): { state: KongHealthState | null; signals: KongWatchSignal[] } {
  const age = raw ? now - Date.parse(raw.generatedAt) : NaN;
  if (!raw || !(age >= -60_000 && age <= FRESH_MS)) return { state: null, signals: [] };
  const hour = raw.lastHour, requests = hour.requests ?? 0, errors = hour.errors5xx ?? 0;
  // More errors than requests is a broken counter, not a very bad hour.
  const measured = hour.measured && hour.requests != null && hour.errors5xx != null && errors <= requests, rate = measured && requests ? errors / requests * 100 : 0;
  // KONG gives one rolling hour. It is judged only when that whole hour comes after the tenth minute of this start.
  const judged = !!bootAt && now - Date.parse(bootAt) >= HOUR + KONG_WARMUP_MS, restarts = raw.restartsLastHour ?? 0;
  const urgent = [...new Set(raw.alerts.filter(row => isUrgent(row.severity)).map(row => kongAlertLabel(row.key)))].slice(0, 10);
  const worst = raw.topRoutes.filter(row => row.errors5xx >= 5 && row.errors5xx <= row.requests).sort((a, b) => b.errors5xx - a.errors5xx).slice(0, 3).map(row => kongRouteName(row.route));
  const verdict = (known: boolean, bad: boolean) => !known ? "unknown" as const : bad ? "bad" as const : "ok" as const;
  const signals: KongWatchSignal[] = [
    { id: "interno:errores", verdict: verdict(judged && measured, errors >= 5 && rate >= 2), severity: errors >= 50 && rate >= 20 ? "critica" : errors >= 20 || rate >= 10 ? "alta" : "media",
      text: `KONG falla por dentro: ${errors} de ${requests} peticiones dieron error en una hora (${percent(rate)}).${worst.length ? ` Donde más: ${worst.join(", ")}.` : ""}` },
    { id: "interno:lento", verdict: verdict(judged && measured && hour.p95Ms != null && requests >= 50, (hour.p95Ms ?? 0) > 3000), severity: "media", text: `KONG va lento por dentro: 1 de cada 20 peticiones tarda ${decimal((hour.p95Ms ?? 0) / 1000)} s o más.` },
    // The only thing judged at any age: a server that dies again and again is always young.
    { id: "interno:reinicios", verdict: verdict(raw.restartsLastHour != null, restarts >= 4), severity: restarts >= 8 ? "critica" : "alta", text: `El servidor de KONG arrancó ${restarts} veces en una hora. Puede ser por publicar varias veces seguidas o porque se está cayendo.` },
    { id: "interno:base", verdict: verdict(judged && raw.dbWaitingMax != null, (raw.dbWaitingMax ?? 0) >= 5), severity: "alta", text: `Hasta ${raw.dbWaitingMax ?? 0} peticiones esperaron turno para usar la base de datos.` },
    { id: "interno:avisos", verdict: verdict(judged, urgent.length > 0), severity: "alta", text: `KONG avisa por dentro: ${urgent.join("; ")}.` },
  ];
  return { signals, state: { checkedAt: raw.generatedAt, measured, minutes: hour.minutesMeasured ?? null, requests: hour.requests ?? null, errors: hour.errors5xx ?? null, ratePct: measured ? Math.round(rate * 10) / 10 : null, p95Ms: hour.p95Ms ?? null,
    routes: raw.topRoutes.slice(0, 5).map(row => ({ route: kongRouteName(row.route), errors5xx: row.errors5xx, requests: row.requests, p95Ms: row.p95Ms ?? null })), labels: urgent, restarts: raw.restartsLastHour ?? null, dbWaiting: raw.dbWaitingMax ?? null, judged } };
}
