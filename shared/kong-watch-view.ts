// What the owner reads about the second watch: urgent messages, daily report lines and panel. Built only from stored
// verdicts and numbers.
import { openKongWatchAlerts, type KongWatchAlert, type KongWatchState } from "./kong-watch-alerts";
import { KONG_NUMBERS, type KongNumber } from "./kong-watch-numbers";
import { KONG_DOORS } from "./kong-watch-security";
import type { KongTechNotice } from "./kong-tech-team";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const decimal = (value: number) => (Math.round(value * 10) / 10).toString().replace(".", ",");
/** Announced outside the daily maximum, like a full outage: a private door that is open cannot wait until tomorrow. */
export const KONG_SECURITY_GROUP = "seguridad:abierta";
const seenNow = (state: KongWatchState, row: KongWatchAlert) => row.seenAt === state.at;
/** Critical ones only; the rest go in the daily report and the panel. */
export function kongWatchNotices(state: KongWatchState): KongTechNotice[] {
  const critical = openKongWatchAlerts(state).filter(row => row.severity === "critica" && seenNow(state, row)), doors = critical.filter(row => row.id.startsWith("seguridad:"));
  return [
    ...(doors.length ? [{ key: `${KONG_SECURITY_GROUP}:${doors.map(row => `${row.id.slice(10)}.${row.episode}`).sort().join(",")}`.slice(0, 200), group: KONG_SECURITY_GROUP,
      text: `KONG · URGENTE: seguridad\n${doors.map(row => `- ${row.text}`).join("\n")}\nLo comprobé dos veces. No guardé nada de lo que se ve ahí.` }] : []),
    ...critical.filter(row => !doors.includes(row)).map(row => ({ key: `v2:${row.id}:${row.episode}${row.id.startsWith("publicacion:") ? `:${state.release?.sha.slice(0, 12) ?? ""}` : ""}`, group: `v2:${row.id}`, text: `KONG · URGENTE\n${row.text}` })),
  ];
}
export const kongWatchCriticalLines = (state: KongWatchState) => openKongWatchAlerts(state).filter(row => row.severity === "critica" && seenNow(state, row)).map(row => row.text);

/** Extra lines for the report of the day. `news` = there is something to tell even if the first watch is quiet. */
export function kongWatchReport(state: KongWatchState): { lines: string[]; news: boolean } {
  const open = openKongWatchAlerts(state), { health, numbers, security, release } = state;
  const unclear = security?.results.filter(row => row.verdict === "no medida").length ?? 0, exposed = security?.results.filter(row => row.verdict === "abierta" || row.verdict === "dudosa").length ?? 0;
  const show = (name: KongNumber) => { const row = numbers!.values[name]; return row?.last7Days == null ? null : `${KONG_NUMBERS[name]} ${row.last7Days} (antes ${row.previous7Days ?? "sin dato"})`; };
  const totals = numbers ? (Object.keys(KONG_NUMBERS) as KongNumber[]).map(show).filter(Boolean) : [];
  return { news: open.length > 0, lines: [
    ...(open.length ? ["Avisos de hoy:", ...open.slice(0, 8).map(row => `- ${row.text}`)] : []),
    !health ? "Errores internos: no medido." : health.warming ? "Errores internos: KONG acababa de arrancar; todavía no se juzgan." : health.errors === null || !health.measured ? "Errores internos: no medido." : `Errores internos en la última hora: ${health.errors} de ${health.requests ?? "?"} peticiones.`,
    totals.length ? `Últimos 7 días: ${totals.join("; ")}.` : "Números de la semana: no medido.",
    !security?.results.length ? "Seguridad: no medido." : exposed ? `Seguridad: ${plural(exposed, "puerta", "puertas")} de ${security.results.length} sin cerrar bien.` : unclear ? `Seguridad: ${security.results.length - unclear} de ${security.results.length} puertas cerradas; ${unclear} no se pudieron comprobar.` : `Seguridad: las ${security.results.length} puertas revisadas están cerradas.`,
    !release?.measured ? `Qué quedó fuera de la última publicación: no medido${release?.reason ? ` (${release.reason})` : ""}.` : release.missing.some(row => row.before) ? null : release.reason || release.missing.some(row => row.before === null) ? "Qué quedó fuera de la última publicación: no lo pude comprobar del todo." : "La última publicación llevó todo lo que estaba fusionado.",
  ].filter((line): line is string => line !== null) };
}

export function kongWatchView(state: KongWatchState) {
  if (!state.at) return null;
  return {
    checkedAt: state.at, alerts: openKongWatchAlerts(state).map(row => ({ id: row.id, severity: row.severity, text: row.text, since: row.openedAt, confirmed: seenNow(state, row) })),
    health: state.health && { ...state.health, start: undefined, rate: state.health.ratePct === null ? null : `${decimal(state.health.ratePct)} %` },
    numbers: state.numbers && (Object.keys(KONG_NUMBERS) as KongNumber[]).map(name => ({ name, label: KONG_NUMBERS[name], ...state.numbers!.values[name] })),
    doors: KONG_DOORS.map(door => { const row = state.security?.results.find(item => item.id === door.id); return { id: door.id, label: door.label, verdict: row?.verdict ?? "no medida", at: row?.at ?? null }; }),
    release: state.release && { version: state.release.sha.slice(0, 7), publishedAt: state.release.publishedAt, measured: state.release.measured, reason: state.release.reason, more: state.release.more, missing: state.release.missing },
  };
}
export type KongWatchView = NonNullable<ReturnType<typeof kongWatchView>>;
