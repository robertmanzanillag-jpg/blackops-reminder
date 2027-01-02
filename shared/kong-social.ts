// "Redes KONG": the week of KONG's own social pages. Pure rules, with no network, no database and no AI: shapes, days in
// Miami's time, what a text may say, and the words that the factory writes.

export const KONG_SOCIAL_NETWORKS = ["facebook", "instagram", "tiktok", "youtube"] as const;
export type KongNetwork = (typeof KONG_SOCIAL_NETWORKS)[number];
export const KONG_NETWORK_NAME: Record<KongNetwork, string> = { facebook: "Facebook", instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube" };
export type KongSocialKind = "flyer_photo" | "flyer_video" | "real_video";
/** The owner's first day in a network (in Miami). Before it nothing of KONG is planned, asked for or sent there. */
export const KONG_STARTS: Partial<Record<KongNetwork, string>> = { instagram: "2027-01-04" };
export const kongTooEarly = (row: { networks: readonly KongNetwork[]; slotAt: string }) => row.networks.length > 0 && row.networks.every(network => kongDay(row.slotAt) < (KONG_STARTS[network] ?? ""));
/** The kinds of video that are compared. The photo of Facebook stays apart. */
export const KONG_FORMATS = ["animated", "still", "short", "hook", "club", "list", "week"] as const;
export type KongFormat = (typeof KONG_FORMATS)[number] | "photo";
export const KONG_FORMAT_NAME: Record<KongFormat, string> = { animated: "Flyer animado", still: "Foto fija con canción", short: "Video corto", hook: "Gancho primero", club: "Video real del club", list: "Lista de noches", week: "Agenda sobre video real", photo: "Foto del flyer" };
/** The looks of the agenda of a week, which are compared among themselves, and how many nights each one can show with time to read them. */
export const KONG_WEEK_DESIGNS = ["list", "one", "ask", "days", "strip"] as const;
export type KongWeekDesign = (typeof KONG_WEEK_DESIGNS)[number];
export const KONG_WEEK_DESIGN: Record<KongWeekDesign, { name: string; nights: number }> = { list: { name: "Lista completa", nights: 5 }, one: { name: "Una fiesta a la vez", nights: 4 }, ask: { name: "Pregunta y opciones", nights: 4 }, days: { name: "Calendario", nights: 5 }, strip: { name: "Casi todo video, con franja", nights: 4 } };
/** What the screens say of a piece: its kind, and its look when it has one. */
export const kongKindName = (row: { kind: KongSocialKind; format?: KongFormat | null; design?: KongWeekDesign | null }) => { const format = kongFormatOf(row); return format === "week" ? `${KONG_FORMAT_NAME.week}: ${KONG_WEEK_DESIGN[row.design ?? "list"].name.toLowerCase()}` : KONG_FORMAT_NAME[format]; };
export const KONG_OWN_MUSIC = "Ya lleva su música: no añadir canción";
/** A piece made before there were kinds says it by what it is. */
export const kongFormatOf = (row: { kind: KongSocialKind; format?: KongFormat | null }): KongFormat => row.kind === "flyer_photo" ? "photo" : row.kind === "real_video" ? row.format === "week" ? "week" : "club" : row.format ?? "animated";
export type KongGuestlist = "ladies" | "everyone" | "men" | null;
export type KongSocialState = "draft" | "needs_media" | "waiting_owner" | "approved" | "queued" | "published" | "failed" | "held" | "rejected";
export type KongVariable = "caption" | "time" | "format";
export type KongVariant = "a" | "b";
export type KongSongName = { dj: string; title: string; searchText: string };
export type KongMedia = { url: string; sha256: string; width: number; height: number; seconds?: number; bytes?: number; /** "own": the music that was playing when it was filmed. No other one is added. */ sound?: "own" };
/** null = it could not be read. Never 0 for "we do not know". `watchSeconds`: how long each person watched, as an average; `watchPart`: that, against the length of the video. Absent = that network does not say it. */
export type KongMetrics = Partial<Record<KongNetwork, { views: number | null; likes: number | null; comments: number | null; shares: number | null; clicks?: number; watchSeconds?: number; watchPart?: number }>>;
/** How a piece of Instagram goes out: by itself and without a song, or by his hand with the DJ's song put inside the app. */
export type KongSound = "none" | "song";
export type KongSocialItem = {
  id: string; weekOf: string; slotAt: string; networks: KongNetwork[]; kind: KongSocialKind; format?: KongFormat; /** Only in the agenda of a week. */ design?: KongWeekDesign; eventIds: string[]; venue: string; guestlistFor: KongGuestlist;
  caption: string; hashtags: string[]; /** Only for YouTube. */ youtubeTitle: string | null; state: KongSocialState; heldReason?: string; /** A guestlist that has just opened: that is why it goes out. */ news?: boolean; /** Only on Instagram. */ sound?: KongSound;
  /** The 1080p master, and the 4K one for YouTube and Facebook when there is. */
  media: KongMedia | null; media4k?: KongMedia | null;
  /** The most played song of who plays, to look for inside the app. Null = it needs one and nobody knows which. Absent = it needs none. */
  song?: KongSongName | null;
  /** Only when Instagram is posted by hand, because its music is put there. */
  instagram?: { scheduledAt: string | null; /** Where it is, as he pasted it. */ url?: string | null };
  /** TikTok is always programmed by hand. Null = still to do. */
  tiktok?: { media: null; scheduledAt: string | null; url?: string | null };
  /** What is there now: text, file, networks and time. An approval is worth only for the one that the owner saw. */
  hash: string; approvedHash?: string; /** "standing": by "Publicar solo", and not by a tap of his. */ approvedBy?: "owner" | "standing"; /** With "Publicar solo" on: why this one still waits for him. */ waits?: string;
  experiment?: { variable: KongVariable; variant: string }; results?: { at24h?: KongMetrics; at7d?: KongMetrics };
};
/** The same post made for several networks (each one is its own piece in the queue) is one thing for the owner: he sees and counts it once. */
export const kongGroupKey = (item: Pick<KongSocialItem, "id" | "slotAt" | "kind" | "format" | "eventIds" | "venue">) => kongFormatOf(item) === "week" ? `week|${item.id}` /* each one has its own video */ : [Date.parse(item.slotAt), item.kind === "flyer_photo" ? "photo" : ["still", "short", "hook", "list"].includes(kongFormatOf(item)) ? kongFormatOf(item) : "video", item.venue, [...item.eventIds].sort().join()].join("|");
export type KongAccount = { network: KongNetwork; label: string; connected: boolean };
/** What is known of each kind of post in one network. `posts` went out; `measured` of them have their views of the first day; `views` is the one in the middle. */
export type KongWorking = { network: KongNetwork; formats: { format: KongFormat; posts: number; measured: number; views: number | null }[]; lead: KongFormat | null; /** Only seems better for now. */ hint?: KongFormat | null; text: string; /** Instagram: without a song against with it. */ sound?: { arms: { sound: KongSound; posts: number; measured: number; views: number | null }[]; text: string } };
/** The looks of the agenda of a week, in all the networks together: each post against what is normal for an agenda in its network. `lead` only with enough of them. */
export type KongDesignStanding = { arms: { design: KongWeekDesign; posts: number; measured: number }[]; lead: KongWeekDesign | null; sure: boolean; text: string };
/** `proposal`: pieces that still wait for his yes and could take another kind. Nothing changes until he says so. */
export type KongWeek = { enabled: boolean; weekOf: string; items: KongSocialItem[]; accounts: KongAccount[]; missing: string[]; working?: KongWorking[]; designs?: KongDesignStanding; proposal?: { id: string; hash: string; format: KongFormat }[]; /** One line for the week: a network that has not started. */ note?: string; auto?: KongAuto; guestlists?: KongGuestlistCount };
/** Open guestlists of the week that is shown, and how many have a post that says it, out or on its way. `missing`: the ones without, and why. `warning`: it is already Wednesday and the weekend has none. */
export type KongGuestlistCount = { open: number; posted: number; missing: string[]; warning?: string };
/** "Publicar solo": off until the owner switches it on in his own session. `at`: the last time that he touched it. */
export type KongAuto = { on: boolean; at: string | null };
export type KongReport = {
  day: string; generatedAt: string | null;
  published: { id: string; at: string; networks: KongNetwork[]; title: string; url?: string; /** It went out by "Publicar solo". */ alone?: boolean }[] | null;
  results: string[] | null; waiting: number | null; failures: { title: string; reason: string; alone?: boolean }[] | null;
  scouts: { written: number | null; replies: number | null };
};
/** One event as KONG tells it. What KONG does not say is null and is never filled in. */
export type KongEvent = {
  id: string; title: string; venue: string; startsAt: string; /** False: only the day is known. */ hourKnown: boolean;
  guestlistFor: KongGuestlist; flyerUrl: string | null; artists: string[]; soldOut: boolean; /** As KONG writes it: some clubs are not in Miami. */ city?: string | null;
  /** KONG can have the same night twice, each with its own guestlist (women and men). One is told; the others that are open are written here. */ alsoFor?: Exclude<KongGuestlist, null>[];
  /** The other numbers and the other flyers that KONG gives to this same night. */ sameIds?: string[]; sameFlyers?: string[];
};

// ---- Days and hours in Miami ----
export const KONG_ZONE = "America/New_York";
const HOUR = 3_600_000;
const clock = new Intl.DateTimeFormat("en-CA", { timeZone: KONG_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const local = (at: number | string) => { const part = Object.fromEntries(clock.formatToParts(new Date(at)).map(item => [item.type, item.value])); return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}`; };
export const kongDay = (at: number | string) => local(at).slice(0, 10);
/** An hour of a day in Miami, also on the days when the clock changes. */
export function kongTime(day: string, hour: string): number { const wanted = Date.parse(`${day}T${hour}:00Z`); let at = wanted; for (let turn = 0; turn < 2; turn++) at += wanted - Date.parse(`${local(at)}:00Z`); return at; }
const noon = (day: string) => Date.parse(`${day}T12:00:00Z`);
export const kongAddDays = (day: string, days: number) => new Date(noon(day) + days * 24 * HOUR).toISOString().slice(0, 10);
export const isKongDay = (value: unknown): value is string => typeof value === "string" && /^20\d\d-\d\d-\d\d$/.test(value) && Number.isFinite(noon(value)) && new Date(noon(value)).toISOString().slice(0, 10) === value;
/** The Monday of that day. By the calendar, never by week numbers: the week that holds New Year is one week. */
export const kongMonday = (day: string) => kongAddDays(day, -((new Date(noon(day)).getUTCDay() + 6) % 7));
const english = (options: Intl.DateTimeFormatOptions) => { const made = new Intl.DateTimeFormat("en-US", { timeZone: KONG_ZONE, ...options }); return (at: string) => made.format(new Date(at)); };
const longDate = english({ weekday: "long", month: "short", day: "numeric" }), shortDate = english({ weekday: "short", month: "short", day: "numeric" }), hourText = english({ hour: "numeric", minute: "2-digit" });
const hourOf = (at: string) => hourText(at).replace(/\u202f/g, " ").replace(":00", "");

// ---- Clubs ----
type Club = { match: RegExp; tag: string; rank: number; tables?: true };
/** The owner's order. LIV, Mynt and Mona are promo tables: whatever KONG's data says, never a guestlist. */
const CLUBS: Club[] = [
  { match: /\bclub space\b|^space\b/i, tag: "#ClubSpace", rank: 0 }, { match: /\bdaer\b/i, tag: "#DAER", rank: 1 }, { match: /\bliv\b/i, tag: "#LIVMiami", rank: 2, tables: true },
  { match: /\bupside\b/i, tag: "#UpsideWynwood", rank: 3 }, { match: /\bfloyd\b/i, tag: "#FloydMiami", rank: 4 }, { match: /\bjolene\b/i, tag: "#JoleneSoundRoom", rank: 5 },
  { match: /\bsable\b/i, tag: "#SableMiami", rank: 6 }, { match: /\bedge\b/i, tag: "#EdgeMiami", rank: 7 }, { match: /\bfactory town\b/i, tag: "#FactoryTown", rank: 8 },
  { match: /\bmynt\b/i, tag: "#MyntLounge", rank: 9, tables: true }, { match: /\bmona\b/i, tag: "#MonaMiami", rank: 9, tables: true },
];
const tagOf = (name: string) => { const words = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 ]+/g, " ").trim().split(/\s+/).filter(Boolean); const text = words.map(word => word[0].toUpperCase() + word.slice(1)).join(""); return /[A-Za-z]/.test(text) && text.length <= 40 ? `#${text}` : null; };
export function kongClub(venue: string): { tag: string; rank: number; tables: boolean } { const club = CLUBS.find(item => item.match.test(venue)); return { tag: club?.tag ?? tagOf(venue) ?? "#MiamiClubs", rank: club?.rank ?? 20, tables: !!club?.tables }; }

// ---- Who plays: KONG has no field for it, so it is read from the title, and a title that only says a day or a party names nobody ----
const NOBODY = /\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bados?|domingos?|january|february|march|april|june|july|august|september|october|november|december|nye|new years?|day one|weeks?|weekend|nights?|days?|pass|party|parties|sessions?|brunch|dinner|happy hour|vip|tables?|now open|trivia|comedy|wrestling|vs|industry|vibes?|rooms?|showcase|takeover|festival|tickets?|tba|special guests?|friends|more|live music|celebration|anniversary|birthday|reggaet[oó]n|perreo|hip[- ]?hop|old school|viejo|nuevo)\b/i;
const PHRASE = /^(?:into|the|she|he|we|no|all|don'?t|off|based|get|call|still|something)\b/i;
export function kongArtists(title: string, venue = ""): string[] {
  // A match or a comedy night is not a line-up, whoever plays in it.
  if (/\bvs\b|\bcomedy\b|\bwrestling\b|\btribute\b/i.test(title)) return [];
  let text = title.replace(/\s+/g, " ").replace(/\s+·.*$/, "").replace(/\s+@\s.*$/, "").replace(/\s*[([][^)\]]*[)\]]/g, "").replace(/['’]s birthday\b.*$/i, "").replace(/\s+birthday celebration$/i, "").replace(/\s+presents\b.*$/i, "").replace(/\s[-–—]\s(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s\d{1,2}$/i, "").trim();
  const at = /^(.+?)\s+at\s+(.+)$/i.exec(text); if (at && (!venue || venue.toLowerCase().includes(at[2].toLowerCase()) || at[2].toLowerCase().includes(venue.toLowerCase()))) text = at[1];
  // "Ana Uno & Beto Dos" may be two people, and "Above & Beyond" is one: they are parted only when both sides have a whole name.
  const whole = (part: string) => { const sides = part.split(/\s+(?:&|and|x)\s+/i); return sides.length > 1 && sides.filter(side => !NOBODY.test(side)).every(side => side.trim().split(/\s+/).length > 1 && !/^(?:the|his|her|los|las)\b/i.test(side)) ? sides : sides.some(side => NOBODY.test(side)) ? sides : [part]; };
  const names = (from: string) => from.split(/\s+(?:\+|×|b2b|\/)\s+|\s*,\s*(?:and\s+|&\s+)?/i).flatMap(whole).map(name => name.replace(/^and\s+/i, "").trim()).filter(name => name && !NOBODY.test(name) && name.length <= 60 && /\p{L}/u.test(name));
  const tail = /\bwith\s+(.+)$/i.exec(text)?.[1] ?? /:\s+(.+)$/.exec(text)?.[1] ?? /\s[-–—]\s(.+)$/.exec(text)?.[1], kept = tail && names(tail).length ? names(tail) : names(text.split(/\s[-–—]\s|:\s/)[0]);
  return kept.length === 1 && PHRASE.test(kept[0]) ? [] : kept.slice(0, 8);
}

// ---- What a text may say ----
export const KONG_CTA = "Link in our profile 👉 kongnightlife.com";
const WHO = { ladies: "LADIES GUESTLIST", everyone: "GUESTLIST FOR EVERYONE", men: "GUESTLIST FOR MEN" } as const;
export type KongFacts = { guestlistFor: KongGuestlist; venues: string[]; titles: string[]; /** As written in the text: "11 PM". */ hours: string[]; /** Only in the agenda of a week: each night has its own guestlist or none, and these are the ones that are open. */ open?: Exclude<KongGuestlist, null>[] };
const openLists = (events: readonly KongEvent[]) => [...new Set(events.flatMap(event => event.guestlistFor ?? []))];
export const kongFacts = (events: readonly KongEvent[], guestlistFor: KongGuestlist, /** The agenda of a week, over a general video. */ week = false): KongFacts => ({ guestlistFor, ...(week ? { open: openLists(events) } : {}), venues: [...new Set(events.map(event => event.venue))], titles: [...new Set(events.flatMap(event => [event.title, kongTitle(event)]))], hours: events.filter(event => event.hourKnown).map(event => hourOf(event.startsAt)) });
const FORBIDDEN: [RegExp, string][] = [
  [/\bfree\b|\bgratis\b|\bgratuit[oa]s?\b|\b(?:no|0|zero|without(?: a)?|skip the) (?:cover|charge|fee)s?\b|\bon (?:us|the house)\b/i, "No se dice «free» ni «gratis»: se dice «complimentary entry»."],
  [/nightlife\s*app/i, "KONG es «the all-in-one app», nunca una «nightlife app»."],
  [/[$€£]|\b(?:usd|dollars?|bucks)\b|\d\s*%|\bdiscounts?\b|\bcheap/i, "No se ponen precios ni descuentos."],
  [/\b(?:18|19|20|21|25)\s*(?:\+|and over|and (?:up|older)|& (?:over|up)|or (?:over|older)|y\/?o\b|years|plus\b)|\b(?:over|must be|ladies|women|men|girls) (?:18|19|20|21|25)\b|\b(?:eighteen|twenty[- ]?one)\b|\bages?\b|\badults? only\b|\ball ages\b/i, "No se ponen edades."],
  [/\b(?:last (?:tickets?|spots?|chance)|almost (?:sold out|full|gone)|only \d+|first \d+|\d+ (?:spots?|tickets?|places?|seats?|passes)|(?:few|limited) (?:spots?|tickets?|places?)|spots? (?:available|remaining|going)|sold out|selling fast|limited|(?:spots?|tickets?) left|guaranteed?|skip the line|open bar|free drinks|best (?:party|club)|vip)\b/i, "No se promete disponibilidad ni nada que no esté confirmado."],
  [/\blink in (?:our |the |my )?bio\b|\b(?:download|dm us|dm me|message us|text us|call us|sign up|rsvp|book now|buy (?:now|tickets?)|follow us|tag (?:a|your)|comment below|swipe|tap (?:the|to)|click)\b/i, `Una sola llamada a la acción: «${KONG_CTA}».`],
  [/https?:|www\.|@\w/i, "No se ponen otros enlaces ni cuentas."],
];
/** The words of an event are not ours: one that says what KONG may not say is left out whole. */
export const kongTitleUsable = (title: string) => title.length >= 2 && title.length <= 140 && !/[\u0000-\u001f<>]/.test(title) && !FORBIDDEN.some(([bad]) => bad.test(title)) && !/#|kongnightlife|guest\s*list/i.test(title);
const HOURS = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)|\b(?:[01]?\d|2[0-3]):[0-5]\d\b|\b(?:until|till?|before) (?:\d|midnight|noon|late)/gi;
const LIKE_HOUR = /\b(?:from|at|by|doors?|opens?|starts?)\s+(?:at\s+)?(?:\d{1,2}|ten|eleven|twelve|nine)\b(?![:/-])|\bmidnight\b|\bnoon\b|o'?clock|\b\d{1,2}\s*p\b|\ball night\b/gi;
/** Every hour that the text says and KONG does not. */
function unconfirmedHours(own: string, hours: readonly string[]): string[] {
  const bare = (text: string) => text.toLowerCase().replace(/[\s.]/g, ""), out = (own.match(HOURS) ?? []).filter(match => !hours.some(hour => bare(hour) === bare(match)));
  return out.length ? out : own.replace(HOURS, " ").match(LIKE_HOUR) ?? [];
}
const SPANISH = /[¿¡ñ]|(?<!\p{L})(?:esta noche|entrada|fiesta|mujeres|para|con|los|las|nuestra|app de|lista de|viernes|sábado|domingo|hoy|mañana|ven|gente)(?!\p{L})/iu;
/** Why a text may not go out, in plain Spanish. Empty = it may. The same for what the factory writes and for what the owner changes. */
export function kongCaptionProblems(caption: string, hashtags: readonly string[], facts: KongFacts): string[] {
  const out = new Set<string>(), tags = hashtags.join(" "), lines = caption.split("\n"), body = caption.split(KONG_CTA).join("\n"); let own = body;
  for (const name of [...facts.titles, ...facts.venues].sort((a, b) => b.length - a.length)) own = own.split(name).join(" ");
  if (!lines[0]?.trim() || lines[0].length > 150 || lines[0].includes("kongnightlife")) out.add("La primera línea tiene que ser el gancho, de 150 letras como mucho.");
  if (caption.split(KONG_CTA).length !== 2 || /kongnightlife/i.test(body)) out.add(`Lleva una sola vez «${KONG_CTA}».`);
  for (const [bad, why] of FORBIDDEN) if (bad.test(own) || bad.test(tags)) out.add(why);
  for (const match of unconfirmedHours(own, facts.hours)) out.add(`KONG no confirma la hora «${match.trim()}».`);
  if (/\bapps?\b/i.test(own.replace(/the all-in-one app\b/gi, ""))) out.add("De KONG se dice «the all-in-one app».");
  if (SPANISH.test(own)) out.add("El texto va en inglés.");
  const lists = own.match(/guest[\s-]*list/gi)?.length ?? 0;
  if (facts.open?.length) { let rest = own; for (const who of facts.open) { if ((lists || /complimentary/i.test(own)) && !own.includes(WHO[who])) out.add(`Hay que decir para quién es: «${WHO[who]}».`); rest = rest.split(WHO[who]).join(" "); } if (/guest[\s-]*list|\bladies\b/i.test(rest)) out.add(`Cada guestlist se dice así: ${facts.open.map(who => `«${WHO[who]}»`).join(", ")}.`); }
  else if (!facts.guestlistFor && (lists || /complimentary/i.test(own))) out.add("KONG no confirma una guestlist aquí: no se nombra.");
  if (facts.guestlistFor && !own.includes(WHO[facts.guestlistFor])) out.add(`Hay que decir para quién es: «${WHO[facts.guestlistFor]}».`);
  if (facts.guestlistFor === "ladies" && (own.match(/LADIES GUESTLIST/g)?.length ?? 0) !== lists) out.add("Siempre «LADIES GUESTLIST», no solo «guestlist».");
  if (facts.guestlistFor && facts.guestlistFor !== "ladies" && /\bladies\b/i.test(own)) out.add("Esa guestlist no es para mujeres.");
  if (/#/.test(caption)) out.add("Los hashtags van aparte.");
  if (hashtags.length < 5 || hashtags.length > 8 || new Set(hashtags.map(tag => tag.toLowerCase())).size !== hashtags.length || hashtags.some(tag => !/^#[\p{L}\p{N}_]{2,40}$/u.test(tag))) out.add("Van de 5 a 8 hashtags, sin repetir.");
  const low = hashtags.map(tag => tag.toLowerCase());
  if (!low.includes("#miami") || !facts.venues.some(venue => low.includes(kongClub(venue).tag.toLowerCase()))) out.add("Los hashtags llevan el local y #Miami.");
  if (kongPublishedText(caption, hashtags).length > 2200) out.add("El texto es demasiado largo.");
  return [...out];
}
/** The same rules for YouTube's title, which goes apart. */
export function kongYoutubeTitleProblems(title: string, facts: KongFacts): string[] {
  const out = new Set<string>(); let own = title; for (const name of [...facts.titles, ...facts.venues].sort((a, b) => b.length - a.length)) own = own.split(name).join(" ");
  if (!title.trim() || title.length > 90 || /[\n<>]/.test(title)) out.add("El título de YouTube lleva de 1 a 90 letras, sin < ni >.");
  for (const [bad, why] of FORBIDDEN) if (bad.test(own)) out.add(why); if (/#|kongnightlife/i.test(own)) out.add("El título de YouTube va sin hashtags ni enlaces."); if (SPANISH.test(own)) out.add("El título de YouTube va en inglés.");
  for (const match of unconfirmedHours(own, facts.hours)) out.add(`KONG no confirma la hora «${match.trim()}».`);
  const lists = own.match(/guest[\s-]*list/gi)?.length ?? 0; if (lists && facts.open) out.add("El título de la agenda no nombra guestlists."); else if (lists && (!facts.guestlistFor || !own.includes(WHO[facts.guestlistFor]) || (facts.guestlistFor === "ladies" && (own.match(/LADIES GUESTLIST/g)?.length ?? 0) !== lists))) out.add("El título no dice bien para quién es la guestlist.");
  return [...out];
}
/** The event itself, with its club and day: never the name of another brand. */
export const kongYoutubeTitle = (events: readonly KongEvent[], list: KongListKind = false, raw = false) => { const weekend = list === "weekend", who = events[0]?.guestlistFor; const text = list === "week" ? `${events.length} parties this week in Miami` : events.length === 1 ? `${place(events[0], raw)}, ${shortDate(events[0].startsAt)}` : list === "open" && who ? `${WHO[who]}: ${events.length} open${nightsWhere(events)}` : `${events.length} nights${weekend ? " this weekend" : ""}${nightsWhere(events, true)}`; return text.length <= 90 ? text : `${text.slice(0, 89).trimEnd()}…`; };
export const kongPublishedText = (caption: string, hashtags: readonly string[]) => `${caption}\n\n${hashtags.join(" ")}`;

// ---- The words that the factory writes, always from templates ----
const bare = (text: string) => text.toLowerCase().replace(/\b(?:miami|nightclub|wynwood|lounge|sound room)\b/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const sameClub = (words: string, venue: string) => { const a = bare(words), b = bare(venue); return !!a && !!b && (a === b || `${b} `.startsWith(`${a} `) || ` ${a} `.includes(` ${b} `)); };
const fullDate = english({ weekday: "long", month: "long", day: "numeric", year: "numeric" });
/** The name of the night without the date and the club that the text says anyway. Only what repeats its own day and its own club goes; if nothing that names it would be left, it stays as KONG writes it. */
export function kongTitle(event: Pick<KongEvent, "title" | "venue" | "startsAt">): string {
  const [, weekday, month, day, year] = /^(\w+), (\w+) (\d+), (\d+)$/.exec(fullDate(event.startsAt)) ?? []; if (!day) return event.title;
  const when = new RegExp(`\\s*[-–—|·,:]?\\s*\\(?(?:(?:${weekday}|${weekday.slice(0, 3)})\\.?,?\\s+)?(?:${month}|${month.slice(0, 3)})\\.?\\s+0?${day}(?:st|nd|rd|th)?(?:,?\\s+${year})?\\)?$`, "i");
  const named = (text: string) => text.length >= 2 && /\p{L}/u.test(text) && !/^(?:the\s+)?(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|nights?|weekends?|party|day one)$/i.test(text), cut = (text: string, next: string) => { const left = next.trim(); return named(left) ? left : text; };
  let text = event.title; text = cut(text, text.replace(when, "")); const at = /^(.+?)\s+(?:at|@)\s+(.+)$/i.exec(text); if (at && sameClub(at[2], event.venue) && bare(at[2]).split(" ").length <= bare(event.venue).split(" ").length) text = cut(text, at[1].replace(when, "")); return text;
}
const withClub = (title: string, venue: string) => { const at = /\s(?:at|@)\s+(.+)$/i.exec(title); return bare(title).includes(bare(venue)) || (at && sameClub(at[1], venue)) ? title : `${title} at ${venue}`; };
const place = (event: KongEvent, raw = false) => withClub(raw ? event.title : kongTitle(event), event.venue);
const when = (event: KongEvent) => longDate(event.startsAt) + (event.hourKnown ? `, ${hourOf(event.startsAt)}` : "");
/** One club by its name; several by the city that KONG gives, or not at all. */
const nightsWhere = (events: readonly KongEvent[], club = false) => { const clubs = new Set(events.map(event => event.venue)), cities = new Set(events.map(event => event.city)), [city] = cities; return club && clubs.size === 1 ? ` at ${events[0].venue}` : cities.size === 1 && city ? ` in ${city}` : clubs.size === 1 ? ` at ${events[0].venue}` : ""; };
/** Every night is another day of the Friday, Saturday and Sunday of that week: only then it is "this weekend". */
export const kongWeekend = (events: readonly Pick<KongEvent, "startsAt">[], weekOf: string) => { const days = events.map(event => kongDay(event.startsAt)); return days.length > 1 && new Set(days).size === days.length && days.every(day => day >= kongAddDays(weekOf, 4) && day <= kongAddDays(weekOf, 6)); };
/** The link of a post that he made himself. `ref`: what the network's own reading needs, null when the link does not say it. Null = it is not a post of KONG there. */
export function kongPostLink(network: "tiktok" | "instagram", text: string): { url: string; ref: string | null } | null {
  let url: URL; try { url = new URL(text.trim().replace(/^(?!https?:)/i, "https://")); } catch { return null; } if (url.username || url.port) return null; const host = url.hostname.toLowerCase().replace(/^(?:www|m)\./, ""), path = url.pathname.replace(/\/+$/, "");
  if (network === "tiktok") { const own = /^\/@kongnightlife\/(?:video|photo)\/(\d{8,25})$/i.exec(path); if (host === "tiktok.com" && own) return { url: `https://www.tiktok.com${path}`, ref: own[1] }; const short = /^\/(?:t\/)?[A-Za-z0-9]{5,20}$/.test(path); return short && (/^v[mt]\.tiktok\.com$/.test(host) || (host === "tiktok.com" && path.startsWith("/t/"))) ? { url: `https://${host}${path}/`, ref: null } : null; }
  const own = /^(?:\/kong\.app)?\/(?:reels?|p)\/([A-Za-z0-9_-]{5,40})$/i.exec(path); return host === "instagram.com" && own ? { url: `https://www.instagram.com/reel/${own[1]}/`, ref: own[1] } : null;
}
/** What a list is about: the three nights of a weekend, guestlists that just opened, or the agenda of a week over a general video. */
export type KongListKind = false | "weekend" | "open" | "week";
/** "a" says who and where at once; "b" opens with a question. Nothing else changes between them. */
export function kongCaption(events: readonly KongEvent[], guestlistFor: KongGuestlist, variant: KongVariant, list: KongListKind = false, /** As KONG writes the title, which is how the first pieces were made. */ raw = false): { caption: string; hashtags: string[] } {
  const weekend = list === "weekend", place1 = (event: KongEvent) => place(event, raw);
  const who = guestlistFor && WHO[guestlistFor], entry = guestlistFor ? "Complimentary entry through KONG, the all-in-one app." : events.every(event => kongClub(event.venue).tables) ? "Promo tables on KONG, the all-in-one app." : "See it on KONG, the all-in-one app."; let lines: string[];
  // Each night says its own guestlist, and only if it is open. Where or when the video was filmed is never said.
  if (list === "week") { const open = events.filter(event => event.guestlistFor).length, rows = events.map(event => `• ${place1(event)}, ${shortDate(event.startsAt)}${event.guestlistFor ? ` (${WHO[event.guestlistFor]})` : ""}`); lines = [variant === "a" ? `This week in Miami: ${events.length} parties on KONG` : "Which one are you picking this week in Miami?", ...rows, !open ? "See them all on KONG, the all-in-one app." : open === events.length ? "Complimentary entry through KONG, the all-in-one app." : "Complimentary entry where it says so, through KONG, the all-in-one app.", "⚠️ Flashing lights."]; }
  else if (events.length === 1) { const [event] = events; lines = variant === "a" ? [who ? `${who}: ${place1(event)}` : `${place1(event)}, ${shortDate(event.startsAt)}`, when(event) + ".", entry] : [`Who are you bringing to ${raw ? event.title : kongTitle(event)}?`, `${who ? `${who}: ` : ""}${place1(event)}, ${when(event)}.`, entry]; }
  else { const rows = events.map(event => `• ${place1(event)}, ${shortDate(event.startsAt)}`), nights = `${events.length} nights${weekend ? " this weekend" : ""}${nightsWhere(events)}`; lines = list === "open" && who ? variant === "a" ? [`${who}: ${events.length} open on KONG`, ...rows, entry] : ["Which one are you picking?", `${who}:`, ...rows, entry] : variant === "a" ? [who ? `${who}: ${nights}` : `${nights}, all on KONG`, ...rows, entry] : ["Which night are you picking?", ...(who ? [`${who}:`] : []), ...rows, entry]; }
  const tags = [...events.flatMap(event => event.artists.filter(name => !/\s(?:&|and|x)\s/i.test(name)).slice(0, events.length > 1 ? 1 : 3)).map(tagOf), ...events.map(event => kongClub(event.venue).tag)].filter((tag): tag is string => !!tag && tag.length > 2), seen = new Set<string>(), hashtags: string[] = [];
  // The club and Miami always fit: names of artists give way first.
  const clubs = [...new Set(events.map(event => kongClub(event.venue).tag))]; for (const tag of [...clubs, "#Miami", ...tags, "#MiamiEvents", "#MiamiMusic", "#MiamiParty"]) if (!seen.has(tag.toLowerCase()) && hashtags.length < 8) { seen.add(tag.toLowerCase()); hashtags.push(tag); }
  return { caption: `${lines.join("\n")}\n\n${KONG_CTA}`, hashtags };
}
