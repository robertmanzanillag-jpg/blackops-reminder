// What the owner reads about the second watch: urgent messages, daily report lines and panel. Built only from stored
// verdicts and numbers.
import { openKongWatchAlerts, type KongWatchAlert, type KongWatchState } from "./kong-watch-alerts";
import { KONG_NUMBERS, type KongNumber } from "./kong-watch-numbers";
import { KONG_PAID_SIGNAL, kongPaidNotice, kongSignalsReport } from "./kong-watch-signals";
import { KONG_SCREENS_DEVICES, KONG_SCREENS_STALE_MS, KONG_SCREEN_IDS } from "./kong-screens";
import { KONG_DEVICE_LABELS, KONG_SCREEN_LABELS, kongScreenCodeText, kongScreenGapText } from "./kong-watch-screens";
import { kongTechDay, KONG_TECH_TIME_ZONE, type KongTechNotice } from "./kong-tech-team";

const SCREENS = KONG_SCREEN_IDS.flatMap(screen => KONG_SCREENS_DEVICES.map(device => `${screen}:${device}`));
const hour = (iso: string) => new Date(iso).toLocaleTimeString("es", { timeZone: KONG_TECH_TIME_ZONE, hour: "2-digit", minute: "2-digit" });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const decimal = (value: number) => (Math.round(value * 10) / 10).toString().replace(".", ",");
/** Announced outside the daily maximum, like a full outage: a private door that is open cannot wait until tomorrow. */
export const KONG_SECURITY_GROUP = "seguridad:abierta";
export const KONG_SECURITY_PER_DAY = 3;
const seenNow = (state: KongWatchState, row: KongWatchAlert) => row.seenAt === state.at;
/** One good measurement is not yet the end of an alert, but it is not silence either. */
const afterwards = (row: KongWatchAlert) => row.ok ? "la última vez que se midió salió bien, falta confirmarlo" : "después no se pudo medir";
const COOLDOWN_MS = 6 * 60 * 60_000;
type Said = ReadonlyArray<{ key: string; group: string; state: string; at: string }>;
/** One message for several alerts of a kind. It goes out when one of them was never said; `now` when it is a new one, not one that came back. */
function together(group: string, rows: Array<{ code: string; episode: number }>, said: Said, now: number) {
  const parts = said.filter(row => row.group === group && row.state !== "unavailable").flatMap(row => row.key.slice(group.length + 1).split(",").map(part => ({ part, code: part.split(".")[0], at: Date.parse(row.at) })));
  const pending = rows.filter(row => !parts.some(item => item.part === `${row.code}.${row.episode}`)); if (!pending.length) return null;
  return { key: `${group}:${rows.map(row => `${row.code}.${row.episode}`).sort().join(",")}`.slice(0, 200), group, now: pending.some(row => !parts.some(item => item.code === row.code && now - item.at < COOLDOWN_MS)) };
}
/** Critical ones measured in this round only; the rest go in the daily report and the panel. */
export function kongWatchNotices(state: KongWatchState, said: Said, now: number): KongTechNotice[] {
  const critical = openKongWatchAlerts(state).filter(row => row.severity === "critica" && seenNow(state, row)), doors = critical.filter(row => row.id.startsWith("seguridad:")), screens = critical.filter(row => row.id.startsWith("pantalla:"));
  const door = together(KONG_SECURITY_GROUP, doors.map(row => ({ code: row.id.slice(10), episode: row.episode })), said, now);
  const screen = together("v2:pantallas", screens.map(row => ({ code: String(SCREENS.indexOf(row.id.slice(9))), episode: row.episode })), said, now);
  // A few immediate messages a day; then one that groups the rest, after the usual wait; then tomorrow.
  const spent = said.filter(row => row.group === KONG_SECURITY_GROUP && row.state !== "unavailable" && kongTechDay(row.at) === kongTechDay(now)).length, grouped = spent === KONG_SECURITY_PER_DAY;
  return [
    ...(door && spent <= KONG_SECURITY_PER_DAY ? [{ ...door, now: door.now && !grouped, text: `KONG · URGENTE: seguridad\n${doors.map(row => `- ${row.text}`).join("\n")}\nLo comprobé dos veces. No guardé nada de lo que se ve ahí.${grouped ? "\nEs el último aviso de seguridad de hoy; lo que cambie sale en la oficina." : ""}` }] : []),
    ...(screen ? [{ ...screen, now: false, text: `KONG · URGENTE: pantallas en blanco\n${screens.slice(0, 8).map(row => `- ${row.text}`).join("\n")}` }] : []),
    ...critical.filter(row => row.id === KONG_PAID_SIGNAL).flatMap(row => kongPaidNotice(row, state.signals, said, now)),
    ...critical.filter(row => !doors.includes(row) && !screens.includes(row) && row.id !== KONG_PAID_SIGNAL).map(row => ({ key: `v2:${row.id}:${row.episode}${row.id.startsWith("publicacion:") ? `:${state.release?.sha.slice(0, 12) ?? ""}` : ""}`, group: `v2:${row.id}`, text: `KONG · URGENTE\n${row.text}` })),
  ];
}
export const kongWatchCriticalLines = (state: KongWatchState) => openKongWatchAlerts(state).filter(row => row.severity === "critica" && seenNow(state, row)).map(row => row.text);

/** Did the last publish carry everything? Said only when every pending step of the branch is known. */
function releaseLine(release: KongWatchState["release"]): string | null {
  if (!release?.measured) return `Qué quedó fuera de la última publicación: no medido${release?.reason ? ` (${release.reason})` : ""}.`;
  const waiting = release.missing.length + release.more, direct = release.direct ? `${plural(release.direct, "cambio", "cambios")} sin número` : "";
  if (!waiting && !direct && !release.reason) return "Todo lo fusionado está publicado.";
  return `Fusionado y sin publicar: ${[waiting ? `${plural(waiting, "cambio", "cambios")} (${release.missing.slice(0, 5).map(row => `#${row.pr}`).join(", ")}${waiting > 5 ? "…" : ""})` : "", direct].filter(Boolean).join(" y ") || "no se sabe"}.${release.reason ? ` No está comprobado del todo: ${release.reason}.` : ""}`;
}
/** Room of the second watch in the nightly report. */
export const KONG_WATCH_REPORT_MAX = 1700;
const ALERTS_SHOWN = 8, ALERTS_MAX = 1200;
const aboutMoney = (row: KongWatchAlert) => /^senal:(?:pago|devoluciones|avisos-pago)/.test(row.id);
/** On a full night the ones about money always stay, the rest enter in their order while they fit, and what is left is counted. */
function fitAlerts(rows: Array<{ row: KongWatchAlert; line: string }>): string[] {
  const kept = new Set(rows.filter(item => aboutMoney(item.row))); let used = [...kept].reduce((sum, item) => sum + item.line.length + 1, 0);
  for (const item of rows) if (!kept.has(item)) { if (kept.size >= ALERTS_SHOWN || used + item.line.length + 1 > ALERTS_MAX) break; kept.add(item); used += item.line.length + 1; }
  return [...rows.filter(item => kept.has(item)).map(item => item.line), ...(kept.size < rows.length ? [`- y ${rows.length - kept.size} más`] : [])];
}
/** Extra lines for the report of the day. An alert counts for the day in which it was last seen, never for a later one. */
export function kongWatchReport(state: KongWatchState, now: number, withRelease = true): { lines: string[]; news: boolean } {
  const today = kongTechDay(now), open = openKongWatchAlerts(state).filter(row => kongTechDay(row.seenAt) === today), { health, numbers, security, release, screens } = state;
  const results = security?.day === today ? security.results : [], unclear = results.filter(row => row.verdict === "no medida").length, exposed = results.filter(row => row.verdict === "abierta" || row.verdict === "dudosa").length;
  const show = (name: KongNumber) => { const row = numbers!.values[name]; return row?.last7Days == null ? null : `${KONG_NUMBERS[name]} ${row.last7Days} (antes ${row.previous7Days ?? "sin dato"})`; };
  const totals = numbers ? (Object.keys(KONG_NUMBERS) as KongNumber[]).map(show).filter(Boolean) : [], failing = screens?.rows.filter(row => row.state === "failed").length ?? 0, looked = screens?.rows.filter(row => row.state !== "not_measured").length ?? 0;
  const gaps = state.gaps.filter(gap => gap.day === today).map(gap => gap.screen), files = security?.privateList ? "" : " Direcciones privadas: no medido.";
  const alerts = open.map(row => ({ row, line: `- ${row.text}${seenNow(state, row) ? "" : ` (visto por última vez a las ${hour(row.seenAt)}; ${afterwards(row)})`}` })), whole = alerts.map(item => item.line);
  const rest = [
    ...(state.signals ? kongSignalsReport(state.signals, now) : []),
    !health?.measured ? "Errores internos: no medido." : !health.judged ? "Errores internos: KONG arrancó hace poco; esa hora no se juzga." : `Errores internos en la última hora: ${health.errors} de ${health.requests} peticiones.`,
    totals.length ? `Últimos 7 días: ${totals.join("; ")}.` : "Números de la semana: no medido.",
    !results.length ? "Seguridad: no medido." : (exposed ? `Seguridad: ${plural(exposed, "puerta", "puertas")} de ${results.length} sin cerrar bien.` : unclear ? `Seguridad: ${results.length - unclear} de ${results.length} puertas cerradas; ${unclear} no se pudieron comprobar.` : `Seguridad: las ${results.length} puertas revisadas están cerradas.`) + files,
    !looked ? "Pantallas en el teléfono: no medido." : `Pantallas en el teléfono: ${failing ? `${failing} de ${looked} fallan` : `${looked} vistas, ninguna falla`}.`,
    ...(gaps.length ? [kongScreenGapText(gaps)] : []),
    withRelease ? releaseLine(release) : null,
  ].filter((line): line is string => line !== null), head = open.length ? ["Avisos de hoy:"] : [], fits = (lines: string[]) => lines.join("\n").length <= KONG_WATCH_REPORT_MAX;
  let lines = [...head, ...whole, ...rest];
  if (whole.length > ALERTS_SHOWN || !fits(lines)) { const shown = [...head, ...fitAlerts(alerts)]; while (rest.length && !fits([...shown, ...rest])) rest.pop(); lines = [...shown, ...rest]; }
  return { news: open.length > 0 || gaps.length > 0, lines };
}

export function kongWatchView(state: KongWatchState, now: number) {
  if (!state.at) return null;
  return {
    checkedAt: state.at, alerts: openKongWatchAlerts(state).map(row => ({ id: row.id, severity: row.severity, text: row.text, since: row.openedAt, seenAt: row.seenAt, confirmed: seenNow(state, row), note: seenNow(state, row) ? null : afterwards(row) })),
    health: state.health && { ...state.health, rate: state.health.ratePct === null ? null : `${decimal(state.health.ratePct)} %` },
    numbers: state.numbers && (Object.keys(KONG_NUMBERS) as KongNumber[]).map(name => ({ name, label: KONG_NUMBERS[name], ...state.numbers!.values[name] })),
    doors: (state.security?.results ?? []).map(({ id, label, verdict, at }) => ({ id, label, verdict, at })), privateDoors: !!state.security?.privateList,
    release: state.release && { version: state.release.sha.slice(0, 7), publishedAt: state.release.publishedAt, measured: state.release.measured, reason: state.release.reason, more: state.release.more, missing: state.release.missing, direct: state.release.direct },
    numbersDay: state.numbers?.day ?? null,
    screens: state.screens && now - Date.parse(state.screens.at) <= KONG_SCREENS_STALE_MS ? { at: state.screens.at, rows: state.screens.rows.map(row => ({ id: `${row.screen}:${row.device}`, label: `${KONG_SCREEN_LABELS[row.screen]} · ${KONG_DEVICE_LABELS[row.device]}`, state: row.state, detail: kongScreenCodeText(row.codes) })) } : null,
  };
}
export type KongWatchView = NonNullable<ReturnType<typeof kongWatchView>>;
