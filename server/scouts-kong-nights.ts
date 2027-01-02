// What KONG really has for the dates of each person, from its own public agenda, and the texts for the groups where the KONG page is. The
// website reads it (one small answer at each visit, the whole agenda every six hours) and leaves it in the database for the office.
// Nothing here posts anywhere: Facebook is never touched by a machine.
import { kongClub, kongTitle, kongDay, type KongEvent } from "@shared/kong-social";
import { goingOut, oldMessage, SCOUT_OLD_MESSAGE, type GoingWhen } from "@shared/scouts-kong-people";
import { forbiddenScoutWords, type ScoutWordRule } from "@shared/scouts-kong-words";
import { scoutDay, scoutSha, tooYoungToGoOut, type ScoutLanguage } from "@shared/scouts-kong";
import { KONG_DEALS_URL, parseKongEvent, readKongAgenda } from "./kong-social-source";
import { YOUNG, type ScoutGroup, type ScoutStore } from "./scouts-kong-store";

export type ScoutNight = { id: string; title: string; venue: string; city: string | null; at: string; hour: boolean; list: "ladies" | "everyone" | "men" | null; address: string | null; rank: number };
export type ScoutAgenda = { nights: ScoutNight[]; readAt: number | null; openAt: number | null };
/** `open`: only the nights with a guestlist that is open right now. */
export type ScoutKong = { all: () => Promise<ScoutNight[]>; open: () => Promise<ScoutNight[]> };
const HOUR = 3_600_000, DAY = 24 * HOUR, MIAMI = /^(?:miami|miami beach|north bay village|miami gardens)$/i;
export const AGENDA_MS = 6 * HOUR, /** Older than this, nothing is promised from it. */ AGENDA_OLD_MS = 30 * HOUR, OPEN_OLD_MS = 2 * HOUR;
const nightOf = (event: KongEvent, address: string | null = null): ScoutNight | null => event.soldOut || (event.city && !MIAMI.test(event.city)) ? null : { id: event.id, title: kongTitle(event).slice(0, 90), venue: event.venue, city: event.city ?? null, at: event.startsAt, hour: event.hourKnown, list: event.guestlistFor, address, rank: kongClub(event.venue).rank };
const ahead = (nights: Array<ScoutNight | null>, now: number) => nights.filter((night): night is ScoutNight => !!night && Date.parse(night.at) > now && Date.parse(night.at) < now + 60 * DAY);
export const configuredScoutKong: ScoutKong = {
  all: async () => (await readKongAgenda()).map(event => nightOf(event)).filter((night): night is ScoutNight => !!night),
  open: async () => { const response = await fetch(KONG_DEALS_URL, { redirect: "error", signal: AbortSignal.timeout(15_000), headers: { Accept: "application/json" } }); const rows = await response.json() as unknown; if (!response.ok || !Array.isArray(rows)) throw Error("KONG_ANSWER_INVALID"); return openNights(rows, Date.now()); },
};
/** KONG's own answer, read with the same rules as its social posts. An address is only what KONG wrote. */
export const openNights = (rows: readonly unknown[], now: number): ScoutNight[] => rows.flatMap(row => { const event = parseKongEvent(row), raw = row as { venueAddress?: unknown; guestlistCutoff?: unknown }; if (!event?.guestlistFor) return []; const cut = typeof raw.guestlistCutoff === "string" && /^20\d\d-\d\d-\d\dT/.test(raw.guestlistCutoff) ? Date.parse(raw.guestlistCutoff) : Infinity; if (cut <= now) return [];
  const night = nightOf(event, typeof raw.venueAddress === "string" && /\d/.test(raw.venueAddress) ? raw.venueAddress.replace(/\s+/g, " ").trim().slice(0, 140) : null); return night ? [night] : []; });
const withOpen = (nights: readonly ScoutNight[], open: readonly ScoutNight[]): ScoutNight[] => { const lists = new Map(open.map(night => [night.id, night])), known = new Set(nights.map(night => night.id)); return [...nights.map(night => ({ ...night, list: lists.get(night.id)?.list ?? null, address: lists.get(night.id)?.address ?? night.address })), ...open.filter(night => !known.has(night.id))]; };
/** Keeps the agenda fresh. What cannot be read stays as it was, with its old hour, and is no longer believed when it is too old. */
export async function refreshScoutAgenda(store: ScoutStore, owner: string, kong: ScoutKong, now: () => number, onlyOpen = false): Promise<ScoutAgenda> {
  let agenda = await store.agenda(owner);
  if (!onlyOpen && (agenda.readAt === null || now() - agenda.readAt >= AGENDA_MS)) try { const nights = ahead(await kong.all(), now()); if (nights.length) { agenda = { ...agenda, nights, readAt: now() }; await store.saveAgenda(owner, agenda); } } catch { /* the one of before */ }
  try { agenda = { ...agenda, nights: ahead(withOpen(agenda.nights, await kong.open()), now()), openAt: now() }; await store.saveAgenda(owner, agenda); } catch { if (agenda.openAt !== null && now() - agenda.openAt > OPEN_OLD_MS) agenda = { ...agenda, nights: agenda.nights.map(night => ({ ...night, list: null })) }; }
  return agenda;
}
/** A party of Friday that starts at one in the morning is still Friday's. */
export const nightDay = (night: Pick<ScoutNight, "at">) => kongDay(Date.parse(night.at) - 6 * HOUR);
/** What KONG has for those dates, the best first: an open guestlist that fits, then his order of clubs. One for each club. */
export function nightsFor(agenda: ScoutAgenda, when: GoingWhen | null, now: number, women = false): ScoutNight[] {
  if (!when || agenda.readAt === null || now - agenda.readAt > AGENDA_OLD_MS) return []; const lists = agenda.openAt !== null && now - agenda.openAt <= OPEN_OLD_MS, seen = new Set<string>();
  const value = (night: ScoutNight) => !lists || !night.list ? 2 : night.list === "everyone" || (night.list === "ladies" && women) ? 0 : 2;
  return agenda.nights.filter(night => Date.parse(night.at) > now + HOUR / 2 && nightDay(night) >= when.from && nightDay(night) <= when.to).map(night => lists ? night : { ...night, list: null }).sort((a, b) => value(a) - value(b) || a.rank - b.rank || a.at.localeCompare(b.at)).filter(night => !seen.has(night.venue) && seen.add(night.venue));
}
/** In which of his lists: first, when nobody knows when it was written, to ask him that; then with a date and something in KONG for it; without a date, to ask it; or with a date for which KONG has nothing yet. */
export type ScoutBucket = "lista" | "fecha" | "espera" | "edad";
export const bucketOf = (agenda: ScoutAgenda, when: GoingWhen | null, now: number): ScoutBucket => !when || when.vague ? "fecha" : nightsFor(agenda, when, now).length ? "lista" : "espera";

/** At each visit: who no longer comes leaves, who has something now goes up, and the order follows the days that are left. */
export async function refreshScoutPeople(store: ScoutStore, owner: string, agenda: ScoutAgenda, now: number): Promise<number> {
  let gone = 0; for (const row of await store.people(owner, now)) {
    const written = row.posted_at ? Date.parse(row.posted_at) : null; if (written !== null && oldMessage(written, now)) { gone++; await store.expirePerson(owner, row.id, SCOUT_OLD_MESSAGE, now); continue; }
    if (!row.his_word && tooYoungToGoOut(row.ask_summary)) { gone++; await store.expirePerson(owner, row.id, YOUNG, now); continue; }
    const seen = goingOut(row.ask_summary, { written, ...(row.posted_about ? { day: null } : {}), now, place: "Miami", chosen: true }), today = scoutDay(now), kept: GoingWhen | null = row.trip_from && row.trip_to ? { from: row.trip_from, to: row.trip_to, ...(row.trip_vague ? { vague: true as const } : {}) } : null;
    const over = kept ? kept.to < today : "no" in seen && seen.no !== "negocio"; if (over) { gone++; await store.expirePerson(owner, row.id, "ya pasó su fecha", now); continue; }
    const when = kept ?? ("no" in seen ? null : seen.when), fit = "no" in seen ? row.fit_score : Math.max(row.source === "pegado" ? 60 : 0, seen.fit), bucket = written === null ? "edad" : bucketOf(agenda, when, now); if (fit !== row.fit_score || bucket !== row.bucket || (!kept && when)) await store.placePerson(owner, row.id, { fit, bucket, when });
  } return gone;
}
/** Texts that offer something that is over, or a guestlist that closed: they do not go out like that. */
export async function refreshScoutOffers(store: ScoutStore, owner: string, agenda: ScoutAgenda, now: number): Promise<void> {
  const open = agenda.openAt !== null && now - agenda.openAt <= OPEN_OLD_MS ? new Set(agenda.nights.filter(night => night.list).map(night => night.id)) : null;
  for (const row of await store.offers(owner)) { const why = Date.parse(row.offer.at) <= now ? "Esa noche ya pasó: el texto ya no sirve." : row.offer.list && open && !open.has(row.offer.id) ? "Esa guestlist ya cerró: el texto ya no sirve." : null; if (why) await store.staleDraft(owner, row.draft, why); }
}

// ---- what is said of a night ----
const LOCALE: Record<ScoutLanguage, string> = { en: "en-US", es: "es", pt: "pt-BR", fr: "fr", it: "it" };
/** Always the day and the date: «tonight» is another night for who reads it tomorrow. */
export const nightDate = (night: ScoutNight, language: ScoutLanguage) => new Intl.DateTimeFormat(LOCALE[language], { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(`${nightDay(night)}T12:00:00Z`));
export const nightHour = (night: ScoutNight) => night.hour ? new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).format(new Date(night.at)).replace(/\u202f/g, " ").replace(":00", "") : null;

// ---- «Para publicar en grupos»: one text for each group and day, for him to paste ----
/** What a rule may say without asking for anything that the text does not already do: the exact address is in it, and it has no link to Facebook.
 * How many posts a group has in a month is how alive it is, and not a limit. Anything else that it says is a condition nobody checks here. */
const RULES_MET = [/\(?["“«]post your event here["”»]\)?/g, /para ofertas locales/g, /con ubicacion exacta|ubicacion exacta/g, /sin enlaces a (?:otros )?grupos o (?:otras )?paginas(?: de facebook)?/g, /sin spam/g, /(?:casi )?sin movimiento/g, /[\d.,]+ publicaciones al mes/g, /para compartir consejos y buenos planes/g, /es de ofertas de viajes/g];
/** Which groups may get one: the page is in it, and its rules are only «permitida», with nothing else or with what the text keeps. He said yes to the ones that publish no rules (January 2, 2027). */
export const groupTakesPosts = (group: ScoutGroup): boolean => { if (!group.member || group.excluded || !/^facebook\.com\//.test(group.key)) return false; let note = group.note.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""); const none = /^sin reglas publicadas(?![a-z])/.test(note), yes = /^(?:promocion )?permitid[ao](?![a-z])/.test(note);
  if (!(none && group.rules_state === "unknown") && !(yes && group.rules_state === "allowed")) return false; note = note.replace(/^sin reglas publicadas|^(?:promocion )?permitid[ao]/, " "); for (const rule of RULES_MET) note = note.replace(rule, " "); return !/[a-z0-9]/.test(note); };
export type ScoutGroupPost = { key: string; name: string; url: string; rule: string; text: string; night: string; done: boolean };
const LIST: Record<"en" | "es" | "fr", Record<"ladies" | "everyone" | "men", string>> = { en: { ladies: "The ladies guestlist is open", everyone: "The guestlist is open for everyone", men: "The guestlist for men is open" }, es: { ladies: "La guestlist para mujeres está abierta", everyone: "La guestlist está abierta para todos", men: "La guestlist para hombres está abierta" }, fr: { ladies: "La guestlist pour les femmes est ouverte", everyone: "La guestlist est ouverte à tous", men: "La guestlist pour les hommes est ouverte" } };
const ENTRY = { en: "complimentary entry", es: "entrada de cortesía", fr: "entrée offerte" }, ROWS = { en: ["Who's going out {d}?", "Plans for {d}?", "For {d}:"], es: ["¿Quién sale {d}?", "¿Plan para {d}?", "Para {d}:"], fr: ["Qui sort {d} ?", "Un plan pour {d} ?", "Pour {d} :"] }, SIGN = { en: "Sign up on KONG, our all-in-one nightlife app", es: "Te apuntas en KONG, nuestra app todo en uno de vida nocturna", fr: "Inscription sur KONG, notre app tout-en-un pour sortir" };
const tongue = (name: string): "en" | "es" | "fr" => /fran[cç]ais|frenchy|french/i.test(name) ? "fr" : /\b(?:en|de|amigos|vacaciones|latinos|argentinos|cubanos|colombianos|venezolanos|viajes|fiestas?)\b/i.test(name) ? "es" : "en";
export function scoutGroupPosts(groups: readonly ScoutGroup[], agenda: ScoutAgenda, done: ReadonlySet<string>, words: readonly ScoutWordRule[], now: number): ScoutGroupPost[] {
  if (agenda.openAt === null || now - agenda.openAt > OPEN_OLD_MS) return []; const today = scoutDay(now), last = scoutDay(now + 7 * DAY);
  // Without an address it is not said: some groups ask for the exact place. The nearest nights first, and another one for each group while there are.
  const nights = agenda.nights.filter(night => night.list && night.address && Date.parse(night.at) > now + HOUR && nightDay(night) <= last).sort((a, b) => nightDay(a).localeCompare(nightDay(b)) || a.rank - b.rank); if (!nights.length) return [];
  return [...groups].filter(groupTakesPosts).sort((a, b) => a.key.localeCompare(b.key)).flatMap((group, index) => { const turn = parseInt(scoutSha(`${today}:${group.key}`).slice(0, 6), 16);
    for (let step = 0; step < nights.length; step++) { const night = nights[(index + step) % nights.length], language = tongue(group.name), hour = nightHour(night), text = [`${ROWS[language][turn % 3].replace("{d}", language === "es" ? `el ${nightDate(night, language).replace(",", "")}` : nightDate(night, language))} ${night.title === night.venue ? night.venue : `${night.title}, ${night.venue}`}${hour ? `, ${hour}` : ""}.`, `${LIST[language][night.list!]}: ${ENTRY[language]}.`, /miami/i.test(night.address!) ? night.address! : `${night.address!}, ${night.city ?? "Miami"}`, `${SIGN[language]}: https://kongnightlife.com`].join("\n"); if (forbiddenScoutWords(text, words).length) continue;
      return [{ key: group.key, name: group.name, url: group.key.replace(/^facebook\.com\//, "https://www.facebook.com/groups/"), rule: group.rules_state === "allowed" ? group.note : `${group.note}. Mira primero qué publican otros.`, text, night: night.id, done: done.has(group.key) }]; } return []; });
}
