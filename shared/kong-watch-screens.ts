// What a phone really shows (runs written by script/kong-screens.ts), read by the second watch. Codes only.
import { z } from "zod";
import { KONG_SCREENS_DEVICES, KONG_SCREENS_STALE_MS, KONG_SCREEN_IDS, kongScreenKnownGaps, openKongScreenProblems, parseKongScreensState, type KongScreenCode, type KongScreenResult } from "./kong-screens";
import type { KongWatchSignal } from "./kong-watch-alerts";

export const KONG_SCREEN_LABELS: Record<KongScreenResult["screen"], string> = { home: "portada", events: "eventos", event: "detalle de un evento", tickets: "compra de entradas", map: "mapa", venues: "locales", venue: "detalle de un local", restaurants: "restaurantes", b2b: "B2B", login: "inicio de sesión" };
export const KONG_DEVICE_LABELS: Record<KongScreenResult["device"], string> = { iphone: "iPhone", android: "Android" };
export const KONG_SCREEN_CODES: Record<KongScreenCode, string> = { NO_RESPONSE: "no respondió", HTTP_ERROR: "dio error", NOT_READY: "KONG dijo que no estaba listo", CRASHED: "el navegador se cerró", BLANK: "sale en blanco", SPINNER: "se queda cargando", ERROR_TEXT: "muestra un error",
  WRONG_SCREEN: "abre otra pantalla", LEFT_KONG: "manda fuera de KONG", CONTENT_MISSING: "falta el contenido", BUTTON_MISSING: "falta un botón", TICKET_PRICE_MISSING: "no sale el precio", TICKET_BUTTON_MISSING: "no sale el botón de comprar", CHECKOUT_NOT_OPEN: "no se abre el pago", PAGE_ERROR: "errores internos en la página",
  REQUEST_FAILED: "una petición falló", REQUEST_NOT_FOUND: "pide algo que no existe", OVERFLOW: "se sale por los lados", SLOW: "tarda mucho", PARTIAL_ERROR_TEXT: "una parte muestra un error", NO_EVENT_FOUND: "no había evento que abrir", NO_VENUE_FOUND: "no había local que abrir",
  NO_KONG_TICKETS: "no había entradas de KONG", NOT_OPEN_TO_VISITORS: "no está abierta a visitantes", ADDRESS_NOT_BUILT: "KONG la anuncia, pero la app todavía no la tiene", SITE_DOWN: "KONG no respondía", TIME_LIMIT: "no dio tiempo", HUMAN_CHECK: "pidió comprobar que es una persona" };
const row = z.object({ screen: z.enum(KONG_SCREEN_IDS), device: z.enum(KONG_SCREENS_DEVICES), state: z.enum(["ok", "warning", "failed", "not_measured"]), codes: z.array(z.string().max(40)).max(8) }).strict();
export const kongScreensViewSchema = z.object({ at: z.string(), rows: z.array(row).max(40) }).strict();
export type KongScreensView = z.infer<typeof kongScreensViewSchema>;
export const kongScreenCodeText = (codes: readonly string[]) => codes.map(code => KONG_SCREEN_CODES[code as KongScreenCode] ?? "otro problema").join(", ");

/** A screen KONG advertises and the app does not have yet. `day` = the daily report that tells it; `told` = it went out, so never again. */
export const kongScreenGapSchema = z.object({ screen: z.enum(KONG_SCREEN_IDS), day: z.string(), told: z.boolean() }).strict();
export type KongScreenGap = z.infer<typeof kongScreenGapSchema>;
type Telling = { previous: readonly KongScreenGap[]; day: string; nextDay: string; /** The day whose report can still go out now. */ due: string | null; reportsSent: ReadonlyArray<{ day: string; text: string }> };
export const kongScreenGapText = (screens: ReadonlyArray<KongScreenGap["screen"]>) => `KONG anuncia pantallas que la app todavía no tiene: ${screens.map(screen => KONG_SCREEN_LABELS[screen]).join(", ")}. No es un fallo nuevo; te lo digo una vez.`;
function tellGaps(now: ReadonlyArray<KongScreenGap["screen"]> | null, { previous, day, nextDay, due, reportsSent }: Telling): KongScreenGap[] {
  const next = (screen: KongScreenGap["screen"]) => ({ screen, day: reportsSent.some(report => report.day === day) ? nextDay : day, told: false });
  // Told = that report went out and really said it. A report that did not go out keeps the gap until it no longer can.
  const said = (gap: KongScreenGap) => reportsSent.some(report => report.day === gap.day && (/pantallas que la app todavía no tiene: ([^.]*)\./.exec(report.text)?.[1] ?? "").split(", ").includes(KONG_SCREEN_LABELS[gap.screen]));
  const old = previous.flatMap(gap => gap.told || said(gap) ? [{ ...gap, told: true }] : gap.day < day && gap.day === due && !reportsSent.some(report => report.day === gap.day) ? [gap]
    : now && !now.includes(gap.screen) ? [] : gap.day < day ? [next(gap.screen)] : [gap]);
  return [...old, ...(now ?? []).filter(screen => !old.some(gap => gap.screen === screen)).map(next)];
}
/** The two latest runs that could measure the screen decide. One bad run is not enough, and an old one is "no medido". */
export function readKongScreens(raw: string | null, now: number, telling: Telling): { state: KongScreensView | null; signals: KongWatchSignal[]; gaps: KongScreenGap[] } {
  const nothing = () => ({ state: null, signals: [], gaps: tellGaps(null, telling) });
  let state; try { state = parseKongScreensState(raw); } catch { return nothing(); }
  const last = state.runs.at(-1), age = last ? now - Date.parse(last.at) : NaN; if (!last || !(age >= -60_000 && age <= KONG_SCREENS_STALE_MS)) return nothing();
  const problems = openKongScreenProblems(state), signals: KongWatchSignal[] = [];
  for (const screen of KONG_SCREEN_IDS) for (const device of KONG_SCREENS_DEVICES) {
    const measured = state.runs.flatMap(run => run.results.filter(item => item.screen === screen && item.device === device && item.state !== "not_measured")), latest = last.results.find(item => item.screen === screen && item.device === device);
    if (!latest || latest.state === "not_measured") continue;
    const open = problems.find(item => item.screen === screen && item.device === device), blank = measured.length >= 2 && measured.slice(-2).every(item => item.codes.includes("BLANK"));
    signals.push({ id: `pantalla:${screen}:${device}`, confirm: 1, verdict: !open ? "ok" : open.runs >= 2 ? "bad" : "unknown", severity: blank ? "critica" : "media",
      text: `Pantalla de ${KONG_SCREEN_LABELS[screen]} en ${KONG_DEVICE_LABELS[device]}: ${kongScreenCodeText(blank ? ["BLANK"] : latest.codes)}. Visto en ${open?.runs ?? 0} revisiones seguidas.` });
  }
  return { signals, gaps: tellGaps(kongScreenKnownGaps(state), telling), state: { at: last.at, rows: last.results.map(({ screen, device, state, codes }) => ({ screen, device, state, codes })) } };
}
