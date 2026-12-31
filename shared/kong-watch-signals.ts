// KONG's own signals (`signals` in its health summary, KONG_WATCH_SIGNALS): WhatsApp reader, cities, money, deliveries and app
// crashes. Pure rules. Nothing KONG writes is ever copied: only numbers, dates and words of this file. Null = "no medido".
import { z } from "zod";
import type { KongWatchSignal } from "./kong-watch-alerts";

export const KONG_SIGNALS_PREFIX = "senal:";
export const KONG_PAID_SIGNAL = "senal:pago-sin-entrada";
export const KONG_SIGNALS_BOUNDS = { whatsappCriticalHours: 24, /** KONG calls it stopped after about six hours; when it does not say since when, those six are counted. */ whatsappSeenHours: 18, cityJobs: 8, paidAgainMs: 3_600_000, webhookFailures: 3, pendingMinutes: 120, deliveries: 20, deliveryShare: 0.2, deliveryFailed: 5, opens: 100, crashes: 5, crashShare: 0.02, crashTimes: 2, crashShareAlone: 0.05 } as const;
const HOUR = 3_600_000, /** KONG answers with its last measurement, up to an hour old, and measures again behind. */ FRESH_MS = 75 * 60_000, EARLY_MS = 5 * 60_000, OLD_MS = 400 * 86_400_000;
/** Public city names. Any other city is counted, never named. */
const CITIES: Record<string, string> = { miami: "Miami", orlando: "Orlando", tampa: "Tampa", jacksonville: "Jacksonville", chicago: "Chicago", "new-york": "Nueva York", ibiza: "Ibiza", "las-vegas": "Las Vegas", barcelona: "Barcelona", paris: "París", "saint-tropez": "Saint-Tropez", cannes: "Cannes",
  dubai: "Dubái", madrid: "Madrid", "los-angeles": "Los Ángeles", "san-francisco": "San Francisco", "san-diego": "San Diego", philadelphia: "Filadelfia", detroit: "Detroit", denver: "Denver", boston: "Boston", "washington-dc": "Washington", "buenos-aires": "Buenos Aires", london: "Londres" };
const DELIVERIES = { codes: "códigos de acceso", emails: "correos", push: "avisos al teléfono" } as const;
const PLATFORMS = { ios: "iPhone", android: "Android", web: "web" } as const;
type Delivery = keyof typeof DELIVERIES; type Platform = keyof typeof PLATFORMS;

const iso = z.string().datetime(), whole = z.number().int().nonnegative(), n = whole.nullable();
const pair = z.object({ sent: whole, failed: whole }).strict().nullable();
const versionRow = z.object({ platform: z.enum(["ios", "android", "web"]), version: z.string().regex(/^\d{1,5}(?:\.\d{1,5}){0,3}$/), opens: n, crashes: whole }).strict();
export const kongSignalsDataSchema = z.object({
  whatsapp: z.object({ /** The last message that came in, not the last check. */ lastReadAt: iso.nullable(), /** The last time it proved it was connected. */ lastCheckAt: iso.nullable(), downSince: iso.nullable(), state: z.enum(["ok", "stale", "off"]).nullable() }).strict(),
  cities: z.array(z.object({ city: z.string().max(20).nullable(), lastSuccessAt: iso.nullable(), /** Of its sources, never both at once. */ jobs: whole, failing: n, overdue: n }).strict()).max(60).nullable(),
  money: z.object({ paidWithoutTicket: n, /** How far back that one looks; null = one day. */ paidWithoutTicketDays: n, refundsWaitingOver24h: n, paidTwice: n, webhookFailures: n, oldestPendingMinutes: n }).strict(),
  delivery: z.object({ codes: pair, emails: pair, push: pair }).strict(),
  app: z.array(versionRow).max(40).nullable(),
}).strict();
export type KongSignalsData = z.infer<typeof kongSignalsDataSchema>;
export const kongSignalsStateSchema = z.object({ version: z.literal(1), /** The round that wrote this. */ at: iso, /** When KONG measured it. */ generatedAt: iso.nullable(), /** KONG measured again since the round before: only then it confirms anything. */ fresh: z.boolean(),
  data: kongSignalsDataSchema.nullable(), /** The reader is off and KONG does not say since when: since we see it so. */ silentSince: iso.nullable(),
  /** Payments without a ticket: the last number, and how many were added since ever. A new one gets its own message. */ unpaid: z.object({ last: whole, added: whole }).strict() }).strict();
export type KongSignalsState = z.infer<typeof kongSignalsStateSchema>;
export const kongSignalsNamespace = (owner: string) => JSON.stringify(["kong-watch-signals-v1", owner]);

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const number = (value: unknown, max: number) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : null;
const time = (value: unknown, now: number) => { const at = typeof value === "string" && value.length <= 40 && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN; return at <= now + EARLY_MS && at > now - OLD_MS ? new Date(Math.min(at, now)).toISOString() : null; };
/** The rules are about one day. Numbers of any other window are not those numbers. */
const day = (value: unknown) => { const own = object(value); return own.windowHours === 24 ? own : {}; };

/** Null = there is nothing to believe: another version, no date, or an old summary. Each part stands on its own. */
export function parseKongSignals(raw: unknown, now: number): { generatedAt: string; data: KongSignalsData } | null {
  const root = object(raw), generatedAt = time(root.generatedAt, now);
  if (root.version !== 1 || !generatedAt || now - Date.parse(generatedAt) > FRESH_MS) return null;
  const readers = object(root.readers), whatsapp = object(readers.whatsapp), money = day(root.money), delivery = day(root.delivery), app = day(root.app);
  const sent = (value: unknown) => { const own = object(value), sent = number(own.sent, 10_000_000), failed = number(own.failed, 10_000_000); return sent === null || failed === null ? null : { sent, failed }; };
  const seen = new Set<string>(), versions = Array.isArray(app.versions) ? app.versions.slice(0, 40).flatMap(item => {
    const row = versionRow.safeParse({ platform: object(item).platform, version: object(item).version, opens: number(object(item).opens, 50_000_000), crashes: number(object(item).crashes, 50_000_000) });
    // More crashes than opens is a broken counter; the same version twice, one that cannot be compared.
    if (!row.success || (row.data.opens !== null && row.data.crashes > row.data.opens)) return []; const key = `${row.data.platform} ${row.data.version}`; if (seen.has(key)) return []; seen.add(key); return [row.data];
  }) : null;
  return { generatedAt, data: {
    whatsapp: { lastReadAt: time(whatsapp.lastReadAt, now), lastCheckAt: time(whatsapp.lastCheckAt, now), downSince: time(whatsapp.downSince, now), state: whatsapp.state === "ok" || whatsapp.state === "stale" || whatsapp.state === "off" ? whatsapp.state : null },
    cities: Array.isArray(readers.cities) && readers.cities.length ? readers.cities.slice(0, 60).map(item => { const row = object(item), market = typeof row.market === "string" ? row.market : ""; return { city: Object.hasOwn(CITIES, market) ? market : null, lastSuccessAt: time(row.lastSuccessAt, now), jobs: number(row.jobs, 100) || KONG_SIGNALS_BOUNDS.cityJobs, failing: number(row.failing, 100), overdue: number(row.overdue, 100) }; }) : null,
    money: { paidWithoutTicket: number(money.paidWithoutTicket, 10_000), paidWithoutTicketDays: number(money.paidWithoutTicketDays, 366), refundsWaitingOver24h: number(money.refundsWaitingOver24h, 10_000), paidTwice: number(money.paidTwice, 10_000), webhookFailures: number(money.webhookFailures, 1_000_000), oldestPendingMinutes: number(money.oldestPendingMinutes, 60 * 24 * 60) },
    delivery: { codes: sent(delivery.codes), emails: sent(delivery.emails), push: sent(delivery.push) },
    app: versions?.length ? versions : null } };
}

/** One round: what KONG says now, next to what was known. The same summary read twice is one measurement, not two. */
export function nextKongSignals(previous: KongSignalsState | null, raw: unknown, now: number): KongSignalsState {
  const read = parseKongSignals(raw, now), at = new Date(now).toISOString(), known = previous?.unpaid ?? { last: 0, added: 0 };
  if (!read) return { version: 1, at, generatedAt: null, fresh: false, data: null, silentSince: previous?.silentSince ?? null, unpaid: known };
  const { state } = read.data.whatsapp, unpaid = read.data.money.paidWithoutTicket;
  // Not measured does not end a silence; only "ok" does.
  const silentSince = state === "ok" ? null : state === null ? previous?.silentSince ?? null : previous?.silentSince ?? at;
  return { version: 1, at, generatedAt: read.generatedAt, fresh: !previous?.generatedAt || Date.parse(read.generatedAt) > Date.parse(previous.generatedAt), data: read.data, silentSince,
    unpaid: unpaid === null ? known : { last: unpaid, added: known.added + Math.max(0, unpaid - known.last) } };
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const percent = (share: number) => `${(Math.round(share * 1000) / 10).toString().replace(".", ",")} %`;
const total = (row: { sent: number; failed: number }) => row.sent + row.failed, failing = (row: { sent: number; failed: number }) => total(row) ? row.failed / total(row) : 0;
const compare = (a: string, b: string) => { const [x, y] = [a, b].map(value => value.split(".").map(Number)); for (let i = 0; i < 4; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0); return 0; };
/** How long the reader has been stopped: KONG's own date, or since we see it so. */
const silence = (state: KongSignalsState, now: number) => { const own = state.data?.whatsapp.downSince, since = own ?? state.silentSince; return !since || state.data?.whatsapp.state === "ok" ? null : { hours: (now - Date.parse(since)) / HOUR, exact: !!own, limit: own ? KONG_SIGNALS_BOUNDS.whatsappCriticalHours : KONG_SIGNALS_BOUNDS.whatsappSeenHours }; };
const mostBad = (row: { jobs: number; failing: number | null; overdue: number | null }) => ((row.failing ?? 0) + (row.overdue ?? 0)) * 2 > row.jobs;
const cityNames = (rows: ReadonlyArray<{ city: string | null }>) => { const known = rows.flatMap(row => row.city ? [CITIES[row.city]] : []).slice(0, 5), rest = rows.length - known.length; return known.length ? `${known.join(", ")}${rest ? ` y ${rest} más` : ""}` : plural(rest, "ciudad", "ciudades"); };
const verdict = (known: boolean, bad: boolean) => !known ? "unknown" as const : bad ? "bad" as const : "ok" as const;

/** The newest version with enough opens against the ones before it, of the same kind of phone. */
export function judgeKongApp(rows: KongSignalsData["app"], platform: Platform) {
  const { opens, crashes, crashShare, crashTimes, crashShareAlone } = KONG_SIGNALS_BOUNDS, own = (rows ?? []).flatMap(row => row.platform === platform && row.opens !== null ? [{ ...row, opens: row.opens }] : []).sort((a, b) => compare(b.version, a.version)), index = own.findIndex(row => row.opens >= opens), latest = own[index];
  if (!latest) return null;
  const older = own.slice(index + 1), before = { opens: older.reduce((sum, row) => sum + row.opens, 0), crashes: older.reduce((sum, row) => sum + row.crashes, 0) }, share = latest.crashes / latest.opens, usual = before.opens >= opens ? before.crashes / before.opens : null;
  return { version: latest.version, share, usual, bad: latest.crashes >= crashes && (usual === null ? share >= crashShareAlone : share >= crashShare && share >= usual * crashTimes) };
}

export function judgeKongSignals(state: KongSignalsState, now: number): KongWatchSignal[] {
  const { data } = state, limits = KONG_SIGNALS_BOUNDS; if (!data || !state.fresh) return [];
  const { whatsapp, cities, money } = data, silent = silence(state, now), late = cities?.filter(mostBad) ?? [];
  const count = (id: string, value: number | null, from: number, severity: KongWatchSignal["severity"], text: string): KongWatchSignal => ({ id, verdict: verdict(value !== null, (value ?? 0) >= from), severity, text });
  const OWNER = "Míralo tú: la fábrica no toca pagos ni manda arreglos de pagos.";
  return [
    count(KONG_PAID_SIGNAL, money.paidWithoutTicket, 1, "critica", `${plural(money.paidWithoutTicket ?? 0, "pago cobrado sin su entrada", "pagos cobrados sin su entrada")} ${money.paidWithoutTicketDays ? `y sin resolver, de los últimos ${money.paidWithoutTicketDays} días` : "en las últimas 24 horas"}. ${OWNER}`),
    // Two equal purchases in a row are often a group buying again, and KONG cannot tell: a line in the report, never an alert.
    count("senal:devoluciones", money.refundsWaitingOver24h, 1, "alta", `${plural(money.refundsWaitingOver24h ?? 0, "devolución espera", "devoluciones esperan")} desde hace más de 24 horas. ${OWNER}`),
    count("senal:avisos-pago", money.webhookFailures, limits.webhookFailures, "alta", `Fallaron ${money.webhookFailures ?? 0} avisos de pago en 24 horas; puede haber compras sin confirmar. ${OWNER}`),
    count("senal:pago-pendiente", money.oldestPendingMinutes, limits.pendingMinutes, "media", `Hay un pago pendiente desde hace ${Math.floor((money.oldestPendingMinutes ?? 0) / 60)} horas. ${OWNER}`),
    // A quiet night brings no messages: only KONG's own verdict on the connection counts, never the hour of the last message.
    { id: "senal:whatsapp", verdict: verdict(whatsapp.state !== null, whatsapp.state !== "ok"), severity: silent !== null && silent.hours >= silent.limit ? "critica" : "alta",
      text: `El lector de WhatsApp está ${whatsapp.state === "off" ? "apagado" : "parado"}${silent && silent.hours >= 1 ? ` desde hace${silent.exact ? "" : " al menos"} ${plural(Math.floor(silent.hours), "hora", "horas")}` : ""}. Mientras siga así no entra nada de WhatsApp.` },
    // One city not measured cannot be called fine; a tired source or two of a city are not an alarm.
    { id: "senal:ciudades", verdict: late.length ? "bad" : verdict(!!cities?.every(row => row.failing !== null && row.overdue !== null), false), severity: "alta", text: `${plural(late.length, "ciudad tiene", "ciudades tienen")} la mayoría de sus fuentes fallando o atrasadas: ${cityNames(late)}.` },
    ...(Object.keys(DELIVERIES) as Delivery[]).map((name): KongWatchSignal => { const row = data.delivery[name];
      return { id: `senal:envio-${name}`, verdict: verdict(!!row && total(row) >= limits.deliveries, !!row && row.failed >= limits.deliveryFailed && failing(row) >= limits.deliveryShare), severity: "alta", text: row ? `No llegan muchos ${DELIVERIES[name]}: fallaron ${row.failed} de ${total(row)} en 24 horas (${percent(failing(row))}).` : "" }; }),
    ...(Object.keys(PLATFORMS) as Platform[]).map((platform): KongWatchSignal => { const row = judgeKongApp(data.app, platform);
      return { id: `senal:app-${platform}`, verdict: verdict(!!row, !!row?.bad), severity: "alta", text: row ? `La app de ${PLATFORMS[platform]} se cierra sola más de la cuenta en la versión ${row.version}: ${percent(row.share)} de las veces que se abre${row.usual === null ? "" : `; en las anteriores, ${percent(row.usual)}`}.` : "" }; }),
  ];
}

/** The nightly report joins these two with what the watcher saw of the cities by itself (shared/kong-watch-areas.ts). */
export const KONG_SIGNALS_CITIES = "Lectura de ciudades", KONG_SIGNALS_NONE = "Dinero, lectores, envíos y app por dentro: no medido.";
/** Lines for the panel and, joined, for the nightly report. Always says what was not measured. */
export function kongSignalsLines(state: KongSignalsState | null, now: number): Array<{ id: string; label: string; text: string }> {
  const data = state && now - Date.parse(state.at) <= 2 * HOUR ? state.data : null, none = "no medido", money = data?.money, silent = data && state ? silence(state, now) : null, value = (count: number | null | undefined) => count ?? none;
  const late = data?.cities?.filter(mostBad).length ?? 0, some = data?.cities?.filter(row => !mostBad(row) && (row.failing || row.overdue)).length ?? 0, unknown = data?.cities?.filter(row => row.failing === null || row.overdue === null).length ?? 0;
  const deliveries = (Object.keys(DELIVERIES) as Delivery[]).map(name => { const row = data?.delivery[name]; return `${DELIVERIES[name]} ${row ? `${row.failed} fallidos de ${total(row)}` : none}`; });
  const app = (Object.keys(PLATFORMS) as Platform[]).flatMap(platform => { const row = judgeKongApp(data?.app ?? null, platform); return row ? [`${PLATFORMS[platform]} ${row.version}, ${percent(row.share)}`] : []; }), crashes = data?.app?.filter(row => row.opens === null).reduce((sum, row) => sum + row.crashes, 0) ?? 0;
  return [
    { id: "money", label: "Dinero, 24 horas", text: !money || Object.entries(money).every(([name, item]) => item === null || name === "paidWithoutTicketDays") ? none : `cobrados sin entrada ${value(money.paidWithoutTicket)}${money.paidWithoutTicketDays ? ` (${money.paidWithoutTicketDays} días)` : ""}; compras iguales seguidas ${value(money.paidTwice)}${money.paidTwice ? " (puede ser un grupo que repite)" : ""}; devoluciones con más de 24 horas ${value(money.refundsWaitingOver24h)}; avisos de pago fallidos ${value(money.webhookFailures)}` },
    { id: "whatsapp", label: "Lector de WhatsApp", text: !data?.whatsapp.state ? none : data.whatsapp.state === "ok" ? "conectado" : `${data.whatsapp.state === "off" ? "apagado" : "parado"}${silent && silent.hours >= 1 ? ` desde hace${silent.exact ? "" : " al menos"} ${plural(Math.floor(silent.hours), "hora", "horas")}` : ""}` },
    { id: "cities", label: KONG_SIGNALS_CITIES, text: !data?.cities ? none : unknown === data.cities.length ? none : `${late} de ${data.cities.length} con la mayoría de sus fuentes mal; ${some} con alguna${unknown ? `; ${unknown} sin medir` : ""}` },
    { id: "delivery", label: "Envíos, 24 horas", text: deliveries.every(item => item.endsWith(none)) ? none : deliveries.join("; ") },
    { id: "app", label: "App que se cierra sola, 24 horas", text: app.length ? app.join("; ") : crashes ? `${plural(crashes, "cierre", "cierres")}; sin saber cuántas veces se abrió no se puede juzgar` : none },
  ];
}
export const kongSignalsReport = (state: KongSignalsState | null, now: number) => { const lines = kongSignalsLines(state, now); return lines.every(row => row.text === "no medido") ? [KONG_SIGNALS_NONE] : lines.map(row => `${row.label}: ${row.text}.`); };
export const kongSignalsView = (state: KongSignalsState | null, now: number) => ({ checkedAt: state?.generatedAt ?? null, rows: kongSignalsLines(state, now) });
export type KongSignalsView = ReturnType<typeof kongSignalsView>;

/** A payment without its ticket is told once, and again when there are more, at most once an hour. `added` only grows, so one
 * that is solved while another arrives is also news. The others keep the usual rules (shared/kong-watch-view.ts). */
export function kongPaidNotice(row: { id: string; text: string; episode: number }, signals: KongSignalsState | undefined, said: ReadonlyArray<{ key: string; group: string; state: string; at: string }>, now: number) {
  const group = `v2:${row.id}`, start = `${group}:${row.episode}:`, key = `${start}${signals?.unpaid.added ?? 0}`, out = said.filter(item => item.group === group && item.state !== "unavailable"), again = out.some(item => item.key.startsWith(start));
  if (out.some(item => item.key !== key && now - Date.parse(item.at) < KONG_SIGNALS_BOUNDS.paidAgainMs)) return [];
  return [{ key, group, now: true, text: `KONG · URGENTE\n${again ? "Hay casos nuevos desde el aviso anterior. " : ""}${row.text}` }];
}
