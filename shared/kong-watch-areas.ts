// Third part of the KONG watcher (KONG_WATCH_AREAS): every city KONG offers, how good its public event lists are, and a
// sample of their images. Pure rules: no network, no AI. The state has its own namespace, so turning this off never touches
// the other watches. Texts are ours and carry only counts and city names, never a title copied from KONG.
import { z } from "zod";
import type { KongWatchSeverity } from "./kong-watch-alerts";
import { KONG_SIGNALS_CITIES, KONG_SIGNALS_NONE } from "./kong-watch-signals";
import { kongTechCodeText, kongTechDay, KONG_TECH_TIME_ZONE, type KongTechNotice } from "./kong-tech-team";

/** The cities of KONG's public app, with their centre. The order is part of the message keys: add new ones at the end. */
export const KONG_CITIES = [
  ["miami", "Miami", 25.77, -80.19], ["buenos-aires", "Buenos Aires", -34.6, -58.4], ["london", "Londres", 51.51, -0.13], ["los-angeles", "Los Ángeles", 34.05, -118.24], ["san-francisco", "San Francisco", 37.77, -122.42], ["san-diego", "San Diego", 32.72, -117.16],
  ["orlando", "Orlando", 28.54, -81.38], ["jacksonville", "Jacksonville", 30.33, -81.66], ["tampa", "Tampa", 27.95, -82.46], ["chicago", "Chicago", 41.88, -87.63], ["philadelphia", "Filadelfia", 39.95, -75.17], ["detroit", "Detroit", 42.33, -83.05],
  ["denver", "Denver", 39.74, -104.99], ["boston", "Boston", 42.36, -71.06], ["washington-dc", "Washington", 38.91, -77.04], ["madrid", "Madrid", 40.42, -3.7], ["new-york", "Nueva York", 40.71, -74.01], ["ibiza", "Ibiza", 38.91, 1.43],
  ["las-vegas", "Las Vegas", 36.17, -115.14], ["barcelona", "Barcelona", 41.39, 2.17], ["paris", "París", 48.86, 2.35], ["saint-tropez", "Saint-Tropez", 43.27, 6.64], ["cannes", "Cannes", 43.55, 7.02], ["dubai", "Dubái", 25.2, 55.27],
] as const;
export const KONG_LISTS = { events: "eventos", venues: "locales", restaurants: "restaurantes", tables: "mesas" } as const;
export type KongList = keyof typeof KONG_LISTS;
const LISTS = Object.keys(KONG_LISTS) as KongList[], AGENDA: readonly KongList[] = ["events", "tables"];
export const kongCityName = (id: string) => KONG_CITIES.find(row => row[0] === id)?.[1] ?? id;

/** Each round asks a few cities, so all of them are seen every six rounds; one place is always for the one that waits most. */
export const KONG_AREAS_CITIES = 4, KONG_AREAS_IMAGES = 3;
/** An empty list is only news where there used to be something, and only once: a season ends, New Year's tables go. */
const HAD = 3, STILL_DAYS = 5, STILL_EVENTS = 5, FULL_PAGE = 40, KNOWN = 200;
/** "In a row" for a city that is read again in the next round. On peak nights rounds are closer, so the two must be too. */
const GAP_MS = 3 * 3_600_000, PEAK_GAP_MS = 45 * 60_000;
/** Two rounds at the same moment are one reading, not two. */
const APART_MS = 5 * 60_000;
export const KONG_IMAGE_MAX_BYTES = 3 * 1024 * 1024, KONG_IMAGE_SLOW_MS = 6000;
const WEEK_MS = 7 * 86_400_000, HOUR = 3_600_000;

/** Thursday to Sunday nights in Miami, from 20:00 to 4:00. */
export function kongPeakHour(now: number): boolean {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: KONG_TECH_TIME_ZONE, weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(now).map(part => [part.type, part.value]));
  const hour = Number(parts.hour), night = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday) - (hour < 4 ? 1 : 0);
  return (hour >= 20 || hour < 4) && [0, 4, 5, 6].includes((night + 7) % 7);
}
/** The office comes every 15 minutes, a little early or late: on peak nights every visit counts. */
export const KONG_PEAK_INTERVAL_MS = 12 * 60_000;

export const KONG_QUALITY = { over: "Eventos ya terminados que siguen a la vista", repeated: "Eventos repetidos", noImage: "Eventos sin foto", noDate: "Eventos sin fecha", noPlace: "Eventos sin lugar", elsewhere: "Eventos de otra ciudad", price: "Precios de 0 o imposibles" } as const;
export type KongQuality = keyof typeof KONG_QUALITY;
const KINDS = Object.keys(KONG_QUALITY) as KongQuality[];
/** Measured on 2026-12-31 in six cities: 40 events a page, 73 to 100 venues; most expensive ticket 200 USD in Miami and
 * 150,000 ARS in Buenos Aires; every event within 25 km of the centre in those two; photos of 23 to 359 KB in under half a second. */
/** Highest believable ticket, by currency. Another currency is not judged. */
const TOP_PRICE: Record<string, number> = { USD: 5000, EUR: 5000, GBP: 5000, AED: 20_000, ARS: 5_000_000 };
const FAR_KM = 150;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "", when = (value: unknown) => text(value) ? Date.parse(text(value)) : NaN;
const number = (value: unknown) => typeof value === "number" ? value : text(value) ? Number(text(value)) : null;
function km(aLat: number, aLon: number, bLat: number, bLon: number) {
  const rad = (n: number) => n * Math.PI / 180, h = Math.sin(rad(bLat - aLat) / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLon - aLon) / 2) ** 2;
  return 12_742 * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** KONG puts one of its own drawings where there is no photo. */
const photo = (value: unknown) => { const url = text(value); return url && !/^(?:https:\/\/[^/]+)?\/assets\/|\/(?:empty|placeholder)[^/]*$/i.test(url) ? url : ""; };
export const kongEventImage = (row: Record<string, unknown>) => photo(row.coverImage) || (Array.isArray(row.images) ? row.images.map(photo).find(Boolean) ?? "" : "") || photo(row.venueImage);

/** When it is over. Without a believable end, a night lasts half a day; when only the day is known, that day and its night. */
export function kongEventEnd(row: Record<string, unknown>): number {
  const start = when(row.startDate), end = when(row.endDate);
  return end > start ? end : start + (row.startDatePrecision === "date" ? 36 : 12) * HOUR;
}
export function readKongEvents(rows: ReadonlyArray<Record<string, unknown>>, city: string, now: number): Record<KongQuality, number> {
  const found = Object.fromEntries(KINDS.map(kind => [kind, 0])) as Record<KongQuality, number>, seen = new Set<string>(), centre = KONG_CITIES.find(row => row[0] === city)!;
  for (const row of rows) {
    const start = when(row.startDate), name = text(row.title).normalize("NFKC").toLowerCase().replace(/\s+/g, " "), place = text(row.venueName) || text(row.venueAddress);
    if (Number.isNaN(start)) found.noDate++;
    else if (kongEventEnd(row) < now - HOUR) found.over++;
    if (name && !Number.isNaN(start)) { const key = JSON.stringify([name, start, place.toLowerCase()]); if (seen.has(key)) found.repeated++; seen.add(key); }
    if (!kongEventImage(row)) found.noImage++;
    if (!place) found.noPlace++;
    const lat = number(row.latitude), lon = number(row.longitude);
    if (lat !== null && lon !== null && Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon) && km(centre[2], centre[3], lat, lon) > FAR_KM) found.elsewhere++;
    const low = number(row.minPrice), high = number(row.maxPrice), top = TOP_PRICE[text(row.priceCurrency).toUpperCase()];
    if ((low === 0 && row.isFreeVerified !== true) || [low, high].some(value => value !== null && (!Number.isFinite(value) || value < 0 || (top !== undefined && value > top))) || (low !== null && high !== null && high < low)) found.price++;
  }
  return found;
}

export type KongAreaRead = { city: string; list: KongList; /** null = it answered as it should. */ code: string | null; count: number;
  /** Only for `events` that answered. */ events?: { quality: Record<KongQuality, number>; ids: Array<{ id: string; start: number }> } };
export type KongImageRead = { url: string; city: string; code: "BROKEN" | "HEAVY" | "SLOW" | "OK" | "UNKNOWN"; /** When its last event is over. */ until: number };

const iso = z.string().datetime();
const alert = z.object({ id: z.string().max(80), city: z.string().max(40), kind: z.string().max(20), severity: z.enum(["critica", "alta", "media"]), text: z.string().max(200), n: z.number().int().nonnegative(), open: z.boolean(), bad: z.number(), ok: z.number(),
  firstBadAt: iso.nullable(), openedAt: iso.nullable(), seenAt: iso, readAt: iso, episode: z.number(),
  /** Only empty, nothing failing: the one night that tells it. After it, empty is what is normal there. */ tellOn: z.string().nullable() }).strict();
const cityState = z.object({ readAt: iso.nullable(), had: z.record(z.number()), known: z.array(z.string().max(16)).max(KNOWN), until: z.number().nullable(), newAt: iso.nullable() }).strict();
const image = z.object({ url: z.string().max(1000), city: z.string().max(40), code: z.enum(["BROKEN", "HEAVY", "SLOW"]), at: iso, bad: z.number(), until: z.number() }).strict();
export const kongAreasStateSchema = z.object({ version: z.literal(1), at: iso.nullable(), cities: z.record(cityState), alerts: z.array(alert).max(300), images: z.array(image).max(40), seenImages: z.array(z.string().max(16)).max(600),
  day: z.string(), lookedImages: z.number() }).strict();
export type KongAreasState = z.infer<typeof kongAreasStateSchema>;
type Alert = KongAreasState["alerts"][number];
export const parseKongAreasState = (raw: string | null): KongAreasState => raw ? kongAreasStateSchema.parse(JSON.parse(raw)) : { version: 1, at: null, cities: {}, alerts: [], images: [], seenImages: [], day: "", lookedImages: 0 };

/** Half known: seen bad once, or good once after an alert. The next round asks again. */
const halfway = (row: Alert) => row.open ? row.ok > 0 : row.bad > 0;
export function nextKongCities(state: KongAreasState, count = KONG_AREAS_CITIES): string[] {
  const read = (city: string) => state.cities[city]?.readAt ?? "", order = KONG_CITIES.map(row => row[0] as string).sort((a, b) => read(a).localeCompare(read(b)));
  const again = order.filter(city => state.alerts.some(row => row.city === city && halfway(row))).slice(0, count - 1);
  return [...again, ...order.filter(city => !again.includes(city))].slice(0, count);
}
/** What to look at again first, then the new ones of the lists that were just read. */
export function nextKongImages(state: KongAreasState, fresh: ReadonlyArray<{ url: string; city: string; hash: string; until: number }>, now: number): Array<{ url: string; city: string; until: number }> {
  const again = state.images.map(row => ({ ...row, until: fresh.find(item => item.url === row.url)?.until ?? row.until })).filter(row => row.until >= now && (row.bad < 2 || now - Date.parse(row.at) > 20 * HOUR)).sort((a, b) => a.at.localeCompare(b.at)).slice(0, KONG_AREAS_IMAGES - 1), left = fresh.filter(row => row.until >= now && !state.seenImages.includes(row.hash) && !state.images.some(item => item.url === row.url));
  // One of each city in turn, so that a long list does not take all the places.
  const turns = [...new Set(left.map(row => row.city))].map(city => left.filter(row => row.city === city)), mixed = Array.from({ length: KONG_AREAS_IMAGES }, (_, index) => turns.map(rows => rows[index])).flat().filter(Boolean);
  return [...again, ...mixed].slice(0, KONG_AREAS_IMAGES).map(({ url, city, until }) => ({ url, city, until }));
}

/** The report is written until 22:00: later than that, it is told the next night. */
const nextReport = (now: number) => kongTechDay(now + 2 * HOUR);
type Signal = { kind: string; city: string; verdict: "bad" | "ok"; severity: KongWatchSeverity; text: string; n?: number; empty?: boolean };
function applySignals(alerts: Alert[], signals: Signal[], now: number, gap: number): Alert[] {
  const at = new Date(now).toISOString(), out = structuredClone(alerts);
  for (const { kind, city, verdict, severity, text, n = 0, empty = false } of signals) {
    const id = `${kind}:${city}`; let row = out.find(item => item.id === id);
    if (!row) { if (verdict === "ok") continue; out.push(row = { id, city, kind, severity, text, n, open: false, bad: 0, ok: 0, firstBadAt: null, openedAt: null, seenAt: at, readAt: at, episode: 0, tellOn: null }); }
    else if (now - Date.parse(row.readAt) < APART_MS) continue;
    if (now - Date.parse(row.readAt) > gap) { row.bad = 0; row.ok = 0; if (!row.open) row.firstBadAt = null; }
    row.readAt = at;
    if (verdict === "bad") {
      Object.assign(row, { bad: row.bad + 1, ok: 0, firstBadAt: row.firstBadAt ?? at, seenAt: at, text, n, severity });
      if (!row.open && row.bad >= 2) Object.assign(row, { open: true, openedAt: row.firstBadAt, episode: row.episode + 1, tellOn: null });
      row.tellOn = !empty ? null : row.open ? row.tellOn ?? nextReport(now) : null;
    } else { row.ok++; row.bad = 0; if (!row.open || row.ok >= 2) Object.assign(row, { open: false, firstBadAt: null }); }
  }
  // Closed ones stay a week, so that one that comes back is a new episode.
  return out.filter(row => now - Date.parse(row.readAt) < WEEK_MS).slice(-300);
}

export function applyKongAreas(previous: KongAreasState, round: { now: number; reads: readonly KongAreaRead[]; images: readonly KongImageRead[]; hash: (value: string) => string }): KongAreasState {
  const state = structuredClone(previous), { now, hash } = round, at = new Date(now).toISOString(), day = kongTechDay(now), signals: Signal[] = [];
  if (state.day !== day) { state.day = day; state.lookedImages = 0; }
  for (const row of state.alerts) if (row.open && row.tellOn && row.tellOn < day) {
    const own = state.cities[row.city]; if (own) for (const list of LISTS) if (row.kind === list || row.kind === "ciudad") own.had[list] = 0;
    Object.assign(row, { open: false, bad: 0, ok: 0, firstBadAt: null, tellOn: null });
  }
  for (const city of new Set(round.reads.map(row => row.city))) {
    const reads = round.reads.filter(row => row.city === city), own = state.cities[city] ??= { readAt: null, had: {}, known: [], until: null, newAt: null }, name = kongCityName(city);
    // Empty where nothing was ever seen: neither good nor bad.
    const judged = reads.map(row => ({ ...row, bad: !!row.code || (!row.count && (own.had[row.list] ?? 0) >= HAD), known: !!row.code || row.count > 0 || (own.had[row.list] ?? 0) >= HAD })).filter(row => row.known);
    const down = reads.length === LISTS.length && judged.every(row => row.bad) && new Set(judged.map(row => AGENDA.includes(row.list))).size === 2;
    if (reads.length === LISTS.length || judged.some(row => !row.bad)) if (judged.length) signals.push({ kind: "ciudad", city, verdict: down ? "bad" : "ok", severity: "critica", text: `${name}: no sale nada (${judged.map(row => KONG_LISTS[row.list]).join(", ")}).`, empty: judged.every(row => !row.code) });
    // Events and their tables end together. Only when the places are gone too is the city without service.
    // A whole city down is one alert, not five.
    if (!down) for (const row of judged) signals.push({ kind: row.list, city, verdict: row.bad ? "bad" : "ok", severity: row.list === "events" || row.list === "venues" ? "alta" : "media",
      text: `${name}, ${KONG_LISTS[row.list]}: ${row.code ? kongTechCodeText(row.code) : `la lista llegó vacía (antes ${own.had[row.list]})`}.`, empty: !row.code });
    const events = reads.find(row => row.list === "events" && !row.code)?.events;
    if (events?.ids.length) {
      for (const kind of KINDS) signals.push({ kind, city, verdict: events.quality[kind] ? "bad" : "ok", severity: "media", text: "", n: events.quality[kind] });
      // KONG sends one page. When it is full, an event further away than the last one seen only moved up: it is not a new one.
      const known = new Set(own.known), ids = events.ids.map(row => ({ ...row, hash: hash(row.id) })), fresh = ids.some(row => !known.has(row.hash) && !(own.until !== null && row.start > own.until));
      if (!own.newAt || fresh) own.newAt = at;
      own.known = [...new Set([...own.known.filter(item => !ids.some(row => row.hash === item)), ...ids.map(row => row.hash)])].slice(-KNOWN);
      own.until = events.ids.length >= FULL_PAGE ? Math.max(...events.ids.map(row => row.start).filter(Number.isFinite), 0) || null : null;
      const still = now - Date.parse(own.newAt) >= STILL_DAYS * 24 * HOUR && events.ids.length >= STILL_EVENTS;
      signals.push({ kind: "parada", city, verdict: still ? "bad" : "ok", severity: "media", text: "", n: Math.floor((now - Date.parse(own.newAt)) / (24 * HOUR)) });
    }
    for (const row of reads) if (!row.code && row.count) own.had[row.list] = row.count;
    own.readAt = at;
  }
  state.alerts = applySignals(state.alerts, signals, now, kongPeakHour(now) ? PEAK_GAP_MS : GAP_MS);
  for (const { url, city, code, until } of round.images) {
    const prior = state.images.find(row => row.url === url);
    if (prior && now - Date.parse(prior.at) < APART_MS) continue;
    if (code !== "UNKNOWN") state.lookedImages++;
    if (code === "OK" || (code === "UNKNOWN" && prior?.bad === 1)) state.images = state.images.filter(row => row !== prior);
    else if (code === "UNKNOWN") { if (prior) prior.at = at; }
    else if (prior) Object.assign(prior, { code, at, until, bad: prior.bad + 1 });
    else state.images = [...state.images, { url, city, code, at, bad: 1, until }].slice(-40);
    if (!prior) state.seenImages = [...state.seenImages, hash(url)].slice(-600);
  }
  // An event that is over takes its image with it.
  state.images = state.images.filter(row => row.until >= now && now - Date.parse(row.at) < WEEK_MS);
  state.at = at; return state;
}

const today = (state: KongAreasState, now: number) => state.alerts.filter(row => row.open && (row.tellOn ? row.tellOn : kongTechDay(row.readAt)) === kongTechDay(now));
const downNow = (state: KongAreasState) => state.alerts.filter(row => row.open && row.kind === "ciudad" && row.seenAt === state.at);
export const kongAreasCriticalLines = (state: KongAreasState) => downNow(state).map(row => row.text);
/** Urgent only for a whole city. Several at once are one message; a city that was already told is not told again. */
export function kongAreasNotices(state: KongAreasState, said: ReadonlyArray<{ key: string; group: string; state: string }>): KongTechNotice[] {
  const group = "areas:ciudades", rows = downNow(state).map(row => ({ row, code: `${KONG_CITIES.findIndex(city => city[0] === row.city)}.${row.episode}` }));
  const told = new Set(said.filter(row => row.group === group && row.state !== "unavailable").flatMap(row => row.key.slice(group.length + 1).split(",")));
  if (!rows.some(item => !told.has(item.code))) return [];
  return [{ key: `${group}:${rows.map(item => item.code).sort().join(",")}`, group, text: `KONG · URGENTE: ${rows.length === 1 ? "una ciudad sin servicio" : `${rows.length} ciudades sin servicio`}\n${rows.slice(0, 8).map(item => `- ${item.row.text}`).join("\n")}${rows.length > 8 ? `\n- y ${rows.length - 8} más` : ""}\nLo comprobé dos veces.` }];
}
const LIMIT = 800, NONE = "Todas las ciudades: no medido.";
/** Lines of the nightly report. The most serious goes first, so it is never what is cut. */
export function kongAreasReport(state: KongAreasState | null, now: number): string[] {
  const day = kongTechDay(now); if (!state?.at || kongTechDay(state.at) !== day) return [NONE];
  const open = today(state, now), measured = KONG_CITIES.filter(([id]) => state.cities[id]?.readAt && kongTechDay(state.cities[id].readAt!) === day).length;
  const group = (kind: string, title: string, end = "") => { const rows = open.filter(row => row.kind === kind).sort((a, b) => b.n - a.n); return rows.length ? [`- ${title}: ${rows.slice(0, 5).map(row => `${kongCityName(row.city)} ${row.n}`).join(", ")}${rows.length > 5 ? ` y ${rows.length - 5} ciudades más` : ""}.${end}`] : []; };
  const lists = open.filter(row => row.kind === "ciudad" || row.kind in KONG_LISTS).sort((a, b) => Number(b.kind === "ciudad") - Number(a.kind === "ciudad") || a.severity.localeCompare(b.severity)), images = state.images.filter(row => row.bad >= 2 && row.until >= now), count = (code: string) => images.filter(row => row.code === code).length;
  const wrong = [["BROKEN", "no cargan"], ["HEAVY", "pesan demasiado"], ["SLOW", "tardan demasiado"]].filter(([code]) => count(code)).map(([code, words]) => `${count(code)} ${words}`);
  const lines = [`Ciudades: ${measured} de ${KONG_CITIES.length} revisadas hoy${open.length ? "." : ", sin problemas confirmados."}`,
    ...lists.slice(0, 5).map(row => `- ${row.text}`), ...(lists.length > 5 ? [`- y ${lists.length - 5} listas más`] : []), ...KINDS.flatMap(kind => group(kind, KONG_QUALITY[kind])), ...group("parada", "Días sin eventos nuevos", " Puede estar parada la búsqueda."),
    !state.lookedImages && !images.length ? "Fotos: no medido." : `Fotos: ${state.lookedImages} miradas hoy; ${wrong.length ? wrong.join(", ") : "ninguna falla"}.`];
  const out: string[] = []; for (const line of lines) if ([...out, line].join("\n").length <= LIMIT) out.push(line);
  return out;
}
/** The cities are told once: what the watcher saw and what KONG says of its own readers go in the same line. The second
 * watch keeps its text as it was; the cities only take what is left of `room`, in whole lines. Without `areas` nothing changes. */
export function joinKongReport(watch: readonly string[], areas: readonly string[], limit: number, room = limit): string {
  const base = watch.join("\n").slice(0, limit); if (!areas.length) return base;
  const start = `${KONG_SIGNALS_CITIES}: `, own = watch.find(line => line.startsWith(start)), none = areas.length === 1 && areas[0] === NONE && watch.includes(KONG_SIGNALS_NONE);
  const rest = watch.filter(line => line !== own && !(none && line === KONG_SIGNALS_NONE)).join("\n").slice(0, limit), out = rest ? [rest] : [];
  const cities = none ? [KONG_SIGNALS_NONE.replace(" y app por dentro:", ", app por dentro, ciudades y fotos:")] : own ? [`${areas[0]} Sus fuentes, según KONG: ${own.slice(start.length)}`, ...areas.slice(1)] : areas;
  const fixed = out.length; for (const line of cities) { if ([...out, line].join("\n").length > room) break; out.push(line); }
  return out.length > fixed ? out.join("\n") : base;
}

/** For the phone screen: how many cities were read in the last 24 hours and what is wrong, one row per kind of fault. */
export function kongAreasView(state: KongAreasState, now: number) {
  const day = 24 * HOUR, near = (at: string | null) => !!at && now - Date.parse(at) <= day, open = state.alerts.filter(row => row.open && near(row.readAt)), kinds = [...KINDS, "parada"];
  const row = (id: string, rows: Alert[], text: string) => ({ id: `areas:${id}`, severity: rows[0].severity, text, since: rows.map(item => item.openedAt ?? item.seenAt).sort()[0], seenAt: rows.map(item => item.seenAt).sort().at(-1)!, confirmed: rows.some(item => item.seenAt === item.readAt) });
  const faults = open.filter(item => !kinds.includes(item.kind)).map(item => row(item.id, [item], item.text));
  for (const kind of kinds) { const rows = open.filter(item => item.kind === kind).sort((a, b) => b.n - a.n); if (rows.length) faults.push(row(kind, rows, `${kind === "parada" ? "Días sin eventos nuevos" : KONG_QUALITY[kind as KongQuality]}: ${rows.slice(0, 5).map(item => `${kongCityName(item.city)} ${item.n}`).join(", ")}${rows.length > 5 ? ` y ${rows.length - 5} ciudades más` : ""}.`)); }
  const images = state.images.filter(item => item.bad >= 2 && item.until >= now).length;
  return { checkedAt: state.at, cities: KONG_CITIES.filter(([id]) => near(state.cities[id]?.readAt ?? null)).length, total: KONG_CITIES.length, faults, images };
}
export type KongAreasView = ReturnType<typeof kongAreasView>;
