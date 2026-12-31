// "Equipo técnico de KONG" on the phone: nine posts, read from what the watcher already stored. Pure rules, no network, no AI.
// A post only works when it has a dated, recent, real result. What nobody measured is "sin datos", never "fine".
import { KONG_TECH_STALE_MS, KONG_TECH_TIME_ZONE, kongTechDay, kongTechRepairText, type KongTechState, type KongTechView } from "./kong-tech-team";
import { isKongPublishReport, plainKongTitle } from "./kong-publish-report";
import { KONG_SCREENS_STALE_MS } from "./kong-screens";
import type { KongAreasView } from "./kong-watch-areas";
import type { KongWatchView } from "./kong-watch-view";

const HOUR = 3_600_000;
/** The nightly report comes once a day; two hours of margin. */
const DAILY_MS = 26 * HOUR;
/** Repairs and reviews only happen when there is something to repair: same window as the detailed panel. */
const REPAIR_MS = 72 * HOUR;

export type KongTestsRead = { at: string; result: "ok" | "failed" | "waiting" };
export type KongCrewExtras = { tests: KongTestsRead | null; message: { at: string; state: "sent" | "failed" } | null };

/** What the nightly report said about the tests of the changes. Null = that report did not look at them. */
export function readKongReportTests(text: string): KongTestsRead["result"] | null {
  if (!isKongPublishReport(text)) return null;
  if (text.startsWith("KONG: listo para publicar")) return "ok";
  if (text.split("\n")[0].includes("no pasan sus pruebas") || /^- .*: una prueba no salió bien\.$/m.test(text)) return "failed";
  return /^(?:Con sus pruebas bien|No están listos):$/m.test(text) ? "waiting" : null;
}
/** The two results that are stored but were not in the panel: the last tests and the last message to the owner. */
export function kongCrewExtras(state: Pick<KongTechState, "reports" | "messages">): KongCrewExtras {
  const tests = [...state.reports].reverse().flatMap(report => { const result = readKongReportTests(report.text); return result ? [{ at: report.builtAt, result }] : []; })[0] ?? null;
  const last = state.messages.filter(row => row.state !== "sending").sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  return { tests, message: last ? { at: last.at, state: last.state === "sent" ? "sent" : "failed" } : null };
}

export const KONG_CREW_IDS = ["vigilante", "pantallas", "ciudades", "dinero", "probador", "reparador", "pruebas", "revisor", "mensajero"] as const;
export type KongCrewId = (typeof KONG_CREW_IDS)[number];
export type KongCrewState = "trabajando" | "problema" | "parado" | "sin datos";
export type KongCrewPost = { id: KongCrewId; name: string; job: string; state: KongCrewState; resultAt: string | null; result: string; next: string };
const POSTS: Record<KongCrewId, { name: string; job: string }> = {
  vigilante: { name: "Vigilante", job: "Entra en KONG cada media hora y comprueba que abre, que responde y que no va lento." },
  pantallas: { name: "Pantallas", job: "Abre KONG como en un iPhone y un Android y mira que cada pantalla se vea bien." },
  ciudades: { name: "Ciudades", job: "Cuida que haya eventos, locales, restaurantes y ofertas, y que estén al día." },
  dinero: { name: "Dinero", job: "Vigila los cobros y las entradas, y que los lectores sigan trayendo eventos." },
  probador: { name: "Probador", job: "Usa KONG como un cliente: entra, busca, compra y revisa su entrada." },
  reparador: { name: "Reparador", job: "Prepara el arreglo de cada fallo. No publica nada." },
  pruebas: { name: "Pruebas", job: "Pasa las pruebas a cada cambio antes de que lo publiques." },
  revisor: { name: "Revisor", job: "Lee cada arreglo con otros ojos y dice si se puede confiar en él." },
  mensajero: { name: "Mensajero", job: "Te manda el informe de la noche y los avisos urgentes." },
};

/** Optional block that another part of the watcher may add. Read with care: it may be missing or have another shape. */
type Signals = { checkedAt: string | null; rows: Array<{ id: string; label: string; text: string }> };
function readSignals(raw: unknown): Signals | "unreadable" | null {
  if (raw === "unreadable") return raw;
  const own = raw as { checkedAt?: unknown; rows?: unknown } | null | undefined;
  if (!own || !Array.isArray(own.rows)) return null;
  const rows = own.rows.filter(row => ["id", "label", "text"].every(key => typeof row?.[key] === "string")) as Signals["rows"];
  return { checkedAt: typeof own.checkedAt === "string" && !Number.isNaN(Date.parse(own.checkedAt)) ? own.checkedAt : null, rows };
}

export type KongCrewInput = { view: KongTechView & { crew?: KongCrewExtras }; watch?: KongWatchView | "unreadable" | null; signals?: unknown; /** Every city. Absent = its switch is off. */ areas?: KongAreasView | "unreadable" | null; /** What GitHub and this app do not watch alike, by name. */ differs?: string[] };
export type KongNow = { state: "up" | "down" | "doubt" | "unknown"; title: string; detail: string };
export type KongFailing = { id: string; severity: "critica" | "alta" | "media"; text: string; note: string; post: KongCrewId };

const LISTS = ["deals", "events", "venues", "restaurants", "promo-tables"], DOORS = ["ready", "home", "js"];
const capital = (text: string) => text.charAt(0).toLocaleUpperCase("es") + text.slice(1);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export function kongAgo(iso: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "hace un momento";
  if (minutes < 60) return `hace ${minutes} min`;
  if (minutes < 48 * 60) return `hace ${plural(Math.round(minutes / 60), "hora", "horas")}`;
  return `hace ${Math.round(minutes / 1440)} días`;
}
const recent = (iso: string | null, now: number, ms: number) => !!iso && now - Date.parse(iso) >= -60_000 && now - Date.parse(iso) <= ms;
/** Who looks after each alert. One that nobody claims stays with the guard, so none is lost. */
function owner(id: string): KongCrewId {
  if (id.startsWith("pantalla:")) return "pantallas";
  if (id.startsWith("areas:")) return "ciudades";
  if (/^senal:(?:pago|devoluciones|avisos-pago|whatsapp|ciudades)/.test(id)) return "dinero";
  return LISTS.includes(id.split(":")[0]) ? "ciudades" : "vigilante";
}

export function buildKongCrew({ view, watch: rawWatch, signals: rawSignals, areas: rawAreas, differs = [] }: KongCrewInput, now: number) {
  const stale = now - Date.parse(view.checkedAt) > KONG_TECH_STALE_MS, watch = rawWatch && rawWatch !== "unreadable" ? rawWatch : null, signals = readSignals(rawSignals), areas = rawAreas && rawAreas !== "unreadable" ? rawAreas : null;
  const skipped = (label: string) => view.notMeasured.some(text => text.startsWith(`${label} (no se pudo comprobar`));
  /** Only the targets that were really asked in the last round. */
  const asked = view.targets.filter(row => row.ok !== null && !skipped(row.label)), team = (id: string) => view.teams.find(row => row.id === id);
  const failing: KongFailing[] = [
    ...view.open.map(row => ({ id: row.cause, severity: row.severity, text: row.text, note: `${row.confirmed ? "" : "En la última revisión no se volvió a ver. "}${row.repair === kongTechRepairText(null) ? "Falta pasárselo al reparador" : capital(row.repair)}.`, post: owner(row.cause) })),
    ...(areas?.faults ?? []).map(row => ({ id: row.id, severity: row.severity, text: row.text, note: row.confirmed ? `Empezó ${kongAgo(row.since, now)}.` : `Visto por última vez ${kongAgo(row.seenAt, now)}.`, post: owner(row.id) })),
    ...(watch?.alerts ?? []).map(row => ({ id: row.id, severity: row.severity, text: row.text, note: row.confirmed ? row.since ? `Empezó ${kongAgo(row.since, now)}.` : "Visto en la última revisión." : `Visto por última vez ${kongAgo(row.seenAt, now)}.`, post: owner(row.id) })),
  ].sort((a, b) => ["critica", "alta", "media"].indexOf(a.severity) - ["critica", "alta", "media"].indexOf(b.severity));

  const post = (id: KongCrewId, state: Exclude<KongCrewState, "problema">, resultAt: string | null, result: string, next: string): KongCrewPost => {
    // Slow or minor things are listed, but only what is serious paints a post red. An old reading cannot accuse anybody.
    const own = failing.filter(row => row.post === id), serious = own.filter(row => row.severity !== "media");
    if (state === "trabajando" && serious.length) return { id, ...POSTS[id], state: "problema", resultAt, result: serious[0].text, next: serious[0].note + (serious.length > 1 ? ` Hay ${serious.length - 1} más abajo, en «Qué falla».` : "") };
    return { id, ...POSTS[id], state, resultAt, result, next };
  };
  const none = "No hay ningún resultado guardado.";

  const guard = (() => {
    const fine = asked.filter(row => row.ok).length;
    if (differs.length) return { id: "vigilante" as const, ...POSTS.vigilante, state: "problema" as const, resultAt: view.checkedAt, result: `GitHub y Replit no vigilan lo mismo: ${differs.join(", ")}.`, next: "Ponerlo igual en los dos lados. Mientras tanto mide GitHub, y Replit solo manda lo que ya está guardado." };
    return stale ? post("vigilante", "parado", view.checkedAt, "Lleva más de 2 horas sin revisar KONG.", "Comprobar por qué se paró. Hasta entonces no sé cómo está KONG.")
      : post("vigilante", "trabajando", view.checkedAt, `${fine} de ${asked.length} partes de KONG respondieron bien.`, "Vuelve a revisar en la próxima ronda, cada media hora.");
  })();
  const screens = (() => {
    const seen = watch?.screens, rows = seen?.rows.filter(row => row.state !== "not_measured") ?? [];
    if (!seen || !rows.length) return post("pantallas", "sin datos", null, rawWatch === "unreadable" ? "No se pudo leer su último resultado." : "No hay una revisión reciente de las pantallas.", "Hacer una nueva revisión con los dos teléfonos.");
    const bad = rows.filter(row => row.state === "failed"), minor = rows.filter(row => row.state === "warning").length;
    if (!recent(seen.at, now, KONG_SCREENS_STALE_MS)) return post("pantallas", "parado", seen.at, "Su última revisión ya es vieja.", "Hacer una nueva revisión con los dos teléfonos.");
    if (bad.length) return { id: "pantallas" as const, ...POSTS.pantallas, state: "problema" as const, resultAt: seen.at, result: `${bad.length === 1 ? "Falla una pantalla" : `Fallan ${bad.length} pantallas`}: ${bad.slice(0, 3).map(row => `${row.label}${row.detail ? ` (${row.detail})` : ""}`).join("; ")}.`, next: "Volver a mirarla para confirmar el fallo y pasarlo al reparador." };
    return post("pantallas", "trabajando", seen.at, `Miró ${plural(rows.length, "pantalla", "pantallas")} y ninguna falla.${minor ? ` ${minor === 1 ? "Una tiene" : `${minor} tienen`} un defecto menor.` : ""}`, "Volver a mirarlas en su próxima ronda.");
  })();
  const cities = (() => {
    const lists = stale ? [] : asked.filter(row => LISTS.includes(row.id)), data = team("datos"), fresh = data?.state === "trabajando" && recent(data.resultAt, now, DAILY_MS), attention = data?.notes[0];
    // The 24 cities: only a recent round counts as work. An old one is said, and Miami's own lists still speak.
    const near = !!areas && recent(areas.checkedAt, now, KONG_TECH_STALE_MS), all = near ? `Leyó ${areas!.cities} de ${areas!.total} ciudades en las últimas 24 horas${areas!.images ? `; ${areas!.images === 1 ? "una foto falla" : `${areas!.images} fotos fallan`}` : ""}.` : areas || rawAreas === "unreadable" ? "Las demás ciudades: sin medir ahora." : "";
    const result = [all, lists.length ? `Las listas de Miami: ${lists.filter(row => row.ok).length} de ${lists.length} respondieron bien.` : "", attention ? `KONG avisa: ${attention}` : ""].filter(Boolean).join(" ");
    if (near || lists.length || fresh) return post("ciudades", "trabajando", near ? areas!.checkedAt : lists.length ? view.checkedAt : data!.resultAt, result || "Los datos de KONG se actualizaron.", near && areas!.cities < areas!.total ? "Leer las ciudades que faltan, unas pocas en cada ronda." : "Volver a leer las listas en la próxima ronda.");
    return data?.resultAt ? post("ciudades", "parado", data.resultAt, result || "No ha dado un resultado nuevo.", "Volver a leer las listas de cada ciudad.") : post("ciudades", "sin datos", null, result || none, "Hacer su primera lectura.");
  })();
  const money = (() => {
    if (signals === "unreadable") return post("dinero", "sin datos", null, "No se pudo leer su último resultado.", "Volver a intentarlo en la próxima ronda.");
    const rows = signals?.rows.filter(row => ["money", "whatsapp", "cities"].includes(row.id) && row.text !== "no medido") ?? [];
    if (!signals?.checkedAt || !rows.length) return post("dinero", "sin datos", null, "KONG todavía no envía los datos de cobros y lectores.", "Conectar ese envío. Este puesto solo avisa: nunca toca pagos.");
    const result = `${rows.map(row => `${row.label}: ${row.text}`).join(". ")}.`;
    return recent(signals.checkedAt, now, KONG_TECH_STALE_MS) ? post("dinero", "trabajando", signals.checkedAt, result, "Volver a medir en la próxima ronda. Nunca toca pagos.")
      : post("dinero", "parado", signals.checkedAt, "Sus datos ya son viejos.", "Esperar a que KONG vuelva a enviarlos.");
  })();
  const repairer = (() => {
    const at = team("reparacion")?.resultAt ?? null, waiting = view.open.length;
    if (!view.flow) return post("reparador", "sin datos", at, none, "Leer el estado de la reparación en la próxima ronda.");
    const last = at ? "Terminó y comprobó un arreglo." : "Todavía no ha terminado ningún arreglo.";
    if (!view.flow.canRepair) return post("reparador", "parado", at, `${last} Ahora está frenado.`, view.flow.blockers[0]?.text || "Quitar lo que lo frena.");
    return post("reparador", team("reparacion")?.state === "trabajando" && recent(at, now, REPAIR_MS) ? "trabajando" : "parado", at, last, waiting ? `${plural(waiting, "fallo abierto", "fallos abiertos")}. El primero: ${view.open[0].repair}.` : "Nada que arreglar ahora. Espera el próximo fallo.");
  })();
  const tests = (() => {
    const last = view.crew?.tests;
    if (!last) return post("pruebas", "sin datos", null, none, "Las pruebas se miran a las 10 de la noche, hora de Miami.");
    const text = { ok: "Todo lo pendiente pasó sus pruebas.", failed: "Hay cambios que no pasan sus pruebas.", waiting: "Hay cambios sin todas sus pruebas terminadas." }[last.result];
    if (!recent(last.at, now, DAILY_MS)) return post("pruebas", "parado", last.at, text, "Volver a mirarlas esta noche a las 10, hora de Miami.");
    if (last.result === "failed") return { id: "pruebas" as const, ...POSTS.pruebas, state: "problema" as const, resultAt: last.at, result: text, next: "No publiques todavía. En el informe está cuál falla." };
    return post("pruebas", "trabajando", last.at, text, "Volver a mirarlas a las 10 de la noche, hora de Miami.");
  })();
  const reviewer = (() => {
    const own = team("revision"), at = own?.resultAt ?? null;
    if (!at) return post("revisor", "sin datos", null, none, "Revisar el próximo arreglo que llegue.");
    return post("revisor", own!.state === "trabajando" && recent(at, now, REPAIR_MS) ? "trabajando" : "parado", at, "Terminó de revisar un arreglo.", view.ready?.awaitingApproval ? `${plural(view.ready.awaitingApproval, "arreglo espera", "arreglos esperan")} tu aprobación.` : "Revisar el próximo arreglo que llegue.");
  })();
  const messenger = (() => {
    const last = view.crew?.message;
    if (!last) return post("mensajero", "sin datos", null, "No hay ningún mensaje guardado.", "Avisarte cuando haya algo que contar.");
    if (!recent(last.at, now, DAILY_MS)) return post("mensajero", "parado", last.at, last.state === "sent" ? "Hace más de un día que no te escribe." : "Su último mensaje no se pudo confirmar.", "Escribirte cuando haya algo que contar.");
    if (last.state === "failed") return { id: "mensajero" as const, ...POSTS.mensajero, state: "problema" as const, resultAt: last.at, result: "No pudo confirmar que te llegara el último mensaje.", next: "Mira el informe aquí abajo por si no te llegó." };
    return post("mensajero", "trabajando", last.at, "Te envió un mensaje.", "Escribirte cuando haya algo que contar.");
  })();
  const testUser = post("probador", "sin datos", null, none, "Encenderlo y conectar su resultado con la oficina.");

  const serious = failing.filter(row => row.severity !== "media").length;
  const kong = ((): KongNow => {
    const at = kongAgo(view.checkedAt, now), broken = view.open.filter(row => row.confirmed && /:(?:caido|contenido)$/.test(row.cause)).map(row => row.cause.split(":")[0]);
    if (stale) return { state: "unknown", title: "No sé cómo está KONG", detail: `La última revisión fue ${at}.` };
    if (broken.includes("site")) return { state: "down", title: "KONG está caído", detail: `Comprobado ${at}.` };
    if (broken.some(id => DOORS.includes(id))) return { state: "down", title: "KONG no abre bien", detail: `Comprobado ${at}.` };
    const doors = asked.filter(row => DOORS.includes(row.id));
    if (doors.some(row => !row.ok)) return { state: "doubt", title: "KONG falló una vez", detail: `Fue ${at}. Falta otra revisión para confirmarlo.` };
    if (doors.length < DOORS.length) return { state: "unknown", title: "No sé cómo está KONG", detail: `La revisión de ${at} no llegó a comprobarlo todo.` };
    return { state: "up", title: "KONG está funcionando", detail: `Comprobado ${at}.${serious ? ` Pero hay ${plural(serious, "fallo abierto", "fallos abiertos")}.` : ""}` };
  })();
  const ready = !view.ready?.measured ? null : { count: view.ready.count, awaiting: view.ready.awaitingApproval ?? 0, titles: view.ready.changes.map(row => ({ text: capital(plainKongTitle(row.title) ?? "Cambio sin nombre"), pr: row.pr })), tests: view.crew?.tests && recent(view.crew.tests.at, now, DAILY_MS) ? view.crew.tests.result : null };
  const report = view.report ? { text: view.report.text, today: view.report.day === kongTechDay(now), day: new Intl.DateTimeFormat("es", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${view.report.day}T12:00:00Z`)),
    hour: new Date(view.report.builtAt).toLocaleTimeString("es", { timeZone: KONG_TECH_TIME_ZONE, hour: "2-digit", minute: "2-digit" }) } : null;
  return { kong, posts: [guard, screens, cities, money, testUser, repairer, tests, reviewer, messenger], failing, stale, ready, report, watchUnreadable: rawWatch === "unreadable" };
}
export type KongCrew = ReturnType<typeof buildKongCrew>;
