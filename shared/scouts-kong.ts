// "Scouts KONG": public conversations of groups coming to Miami and businesses that bring them, one proposed answer for each,
// and the owner's tap. Pure rules: no network, no database, no AI.
import { createHash } from "node:crypto";
export { saysKongIsMine } from "./scouts-kong-words";

export const SCOUT_STATES = ["encontrado", "aprobado", "enviado", "respondio", "entro_kong", "descartado"] as const;
export type ScoutState = (typeof SCOUT_STATES)[number];
export type ScoutRules = "allowed" | "forbidden" | "unknown";
export type ScoutKind = "persona" | "aliado";
export type ScoutSourceState = "checked" | "blocked" | "failed" | "skipped";
/** `found`: null = not measured. Never 0 for "we do not know". */
export type ScoutSourceResult = { source: string; state: ScoutSourceState; reason: string; found: number | null };
export const SCOUT_ZONE = "America/New_York";
/** A goal, not a quota: it is never padded with weak, old or repeated leads. */
export const SCOUT_GOAL = 100;
export const SCOUT_KEEP_DAYS = 90;
/** YouTube lets its data be kept 30 days without refreshing it. */
export const SCOUT_YOUTUBE_DAYS = 30;
export const SCOUT_MIN_FIT = 45;
/** Only these get a draft by themselves; the rest get one when the owner asks for it. */
export const SCOUT_DRAFT_FIT = 45;

const NEXT: Record<ScoutState, ScoutState | null> = { encontrado: "aprobado", aprobado: "enviado", enviado: "respondio", respondio: "entro_kong", entro_kong: null, descartado: null };
export const isScoutState = (value: unknown): value is ScoutState => (SCOUT_STATES as readonly unknown[]).includes(value);
/** One step forward, or discarded at any moment. Going back is only the owner's undo (server/scouts-kong-store.ts). */
export const scoutMoveAllowed = (from: ScoutState, to: ScoutState) => to === "descartado" ? from !== "descartado" : NEXT[from] === to;

export const scoutSha = (value: string) => createHash("sha256").update(value).digest("hex");
export const scoutDay = (now: number) => new Intl.DateTimeFormat("en-CA", { timeZone: SCOUT_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
export const scoutHour = (now: number) => Number(new Intl.DateTimeFormat("en-US", { timeZone: SCOUT_ZONE, hour: "2-digit", hourCycle: "h23" }).format(now));

const bare = (host: string) => host.toLowerCase().replace(/\.$/, "").replace(/^(?:www|m|mobile|mbasic|old|new|np|amp)\./, "");
export const onDomain = (host: string, domain: string) => bare(host) === domain || bare(host).endsWith(`.${domain}`);
export const isReddit = (host: string) => ["reddit.com", "redd.it", "redditmedia.com"].some(domain => onDomain(host, domain));
/** The same page written in different ways becomes one address. Null = not a public web address. */
export function canonicalScoutUrl(raw: string): string | null {
  let url: URL; try { url = new URL(raw.trim()); } catch { return null; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port || raw.length > 1500) return null;
  let host = bare(url.hostname); if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,24}$/.test(host)) return null;
  if (host === "youtu.be") { const video = /^\/([\w-]{6,20})$/.exec(url.pathname)?.[1]; if (!video) return null; url.searchParams.set("v", video); url.pathname = "/watch"; host = "youtube.com"; }
  const keep = [...url.searchParams].filter(([name]) => /^(?:t|f|topic|thread|tid|story_fbid|id|showtopic|v|lc)$/i.test(name) && !(name === "t" && host === "youtube.com")).sort(([a], [b]) => a.localeCompare(b));
  const path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/(?:page[-/]?\d+|amp|latest|unread)\/?$/i, "").replace(/\/+$/, "");
  return `https://${host}${path}${keep.length ? `?${keep.map(([name, value]) => `${name.toLowerCase()}=${encodeURIComponent(value)}`).join("&")}` : ""}`;
}
/** The conversation itself, whatever link leads to it: a comment of it, a page of it, a share link with its number. */
export function scoutThreadKey(canonical: string): string {
  const url = new URL(canonical), host = url.hostname, path = url.pathname;
  const reddit = isReddit(host) && (/\/comments\/([a-z0-9]+)/i.exec(path) ?? (host === "redd.it" ? /^\/([a-z0-9]+)/i.exec(path) : null)); if (reddit) return `reddit:${reddit[1].toLowerCase()}`;
  if (host === "youtube.com" && url.searchParams.get("lc")) return `youtube:${url.searchParams.get("lc")!.split(".")[0]}`;
  if (onDomain(host, "facebook.com")) { const id = /\/(?:posts|permalink)\/(?:[^/]*?)(\d{6,})/.exec(path)?.[1] ?? url.searchParams.get("story_fbid"); if (id) return `facebook:${id}`; }
  if (/(?:^|\.)tripadvisor\./.test(host)) { const id = /ShowTopic-g\d+-i\d+-k(\d+)/i.exec(path)?.[1]; if (id) return `tripadvisor:${id}`; }
  const numbered = /\/(?:t|topic|thread|threads|discussion|viewtopic)\/(?:[^/]*?[.-]|[^/]+\/)?(\d{2,})(?:[/.-].*)?$/i.exec(path); if (numbered) return `${host}:${numbered[1]}`;
  return `${host}${path.toLowerCase()}${url.search}`;
}

const word = (list: string) => new RegExp(`(?<![\\p{L}])(?:${list})(?![\\p{L}])`, "iu");
const PHONE = /(?:\+|00)?\(?\d[\d\s().-]{6,}\d/g, EMAIL = /[\w.+-]+\s*(?:@|\(at\)|\[at\])\s*[\w-]+(?:\.[\w-]+)+/gi, LINK = /(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|net|org|io|me|app|link|gg|co)\b\S*/gi, HANDLE = /(^|[\s(,;:])@[\w.]{2,}/g;
const AGE = /\b\d{1,2}\s*(?:años?(?: de edad)?|anos?|ans|anni|years?[\s-]*olds?|y\/?o)(?![\p{L}])/giu;
const DATE = /^\d{4}[-./]\d{1,2}[-./]\d{1,2}$|^\d{1,2}[-./]\d{1,2}[-./]\d{2,4}$/;
const CUT = "…";
/** Leftovers of a model's way of quoting: links in brackets, source marks, bold, headings. And what stays open at the end. */
const plainText = (text: string) => text.replace(/【[^】]*(?:】|$)/g, " ").replace(/\b(?:cite)?turn\d+(?:search|news|view|fetch)\d+\b/gi, " ").replace(/\(\s*\[[^\]]*\]\(\s*(?:https?:|www\.)[^)]*\)?\s*\)?/gi, " ").replace(/!?\[([^\]]*)\]\(\s*(?:https?:|www\.|\/)[^)]*(?:\)|$)/gi, "$1").replace(/\(\s*(?:https?:\/\/)?(?:[\w-]+\.)+[a-z]{2,24}(?:[/?#][^\s)]*)?\s*\)/gi, " ").replace(/\*\*|__|~~/g, "").replace(/(^|\s)#{1,6}\s+/g, "$1");
const ends = (text: string) => { let left = text.replace(/\(\s*[\[\](),;]*\s*\)|\[\s*\]/g, " ").replace(/\s+/g, " ").replace(/\s+([,.;:!?)](?:\s|$))/g, "$1").trim(); for (;;) { const next = left.replace(/(?:[\s([{«“,;:|/–—-]|\[)+$/u, ""); if (next === left) return left; left = next; } };
/** Never in the middle of a word, and never with a bracket left open. */
function short(text: string, max: number): string {
  if (text.length <= max) return text; let left = text.slice(0, max - CUT.length); if (/[\p{L}\p{N}]$/u.test(left) && /^[\p{L}\p{N}]/u.test(text.slice(left.length))) { const space = left.search(/\s\S*$/); if (space > 0) left = left.slice(0, space); }
  for (const [open, shut] of ["()", "[]", "«»", "“”"]) { const at = left.lastIndexOf(open); if (at > 0 && left.indexOf(shut, at) < 0) left = left.slice(0, at); } left = ends(left).replace(/[.]+$/, ""); return left ? `${left}${CUT}` : ends(text.slice(0, max));
}
/** A summary that was kept before this cleaning existed. */
export const tidyScoutText = (text: string) => { const left = ends(plainText(text)); return left.length >= 190 && !/[.!?…)»”]$/.test(left) ? short(`${left}x`, left.length) : left; };
/** What may be kept of a text written by a person: no phone, mail, link, user name or age. Dates and sizes stay. */
export const redactScoutText = (text: string, max = 400) => short(ends(plainText(text).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069<>`]/g, " ").replace(EMAIL, " ").replace(LINK, " ").replace(HANDLE, "$1").replace(AGE, " ")
  .replace(PHONE, found => found.replace(/\D/g, "").length >= 7 && !DATE.test(found.trim()) ? " " : found)), max);
/** Anything that points to minors is left out whole, before it is stored. */
export function mentionsMinors(text: string): boolean {
  const ages = [...text.matchAll(/\b(\d{1,2})[\s-]*(?:años|anos|ans|anni|years?[\s-]*olds?|y\/?o)(?![\p{L}])/giu)].map(match => Number(match[1]));
  return ages.some(age => age < 18) || /(?<![\p{L}])(?:menor(?:es)? de edad|minors?|under ?(?:18|21|age)|teen(?:s|ager|agers)?|adolescentes?|quincea[ñn]era|quince años|sweet (?:16|sixteen)|high ?school|secundaria|bachillerato|colegio|mis? hij[oa]s?|our kids|my (?:kids?|son|daughter)|niñ[oa]s|crianças|enfants|bambini)(?![\p{L}])/iu.test(text);
}

const words = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").match(/[a-z0-9]+/g) ?? [];
const share = (a: Set<string>, b: Set<string>) => { if (!a.size || !b.size) return 0; let both = 0; a.forEach(item => { if (b.has(item)) both++; }); return both / (a.size + b.size - both); };
/** 0 = nothing in common, 1 = the same. Pairs of words, so that a template with other words in the gaps is noticed. */
export function scoutSimilarity(a: string, b: string): number {
  const pairs = (text: string) => { const list = words(text); return new Set(list.slice(1).map((word, index) => `${list[index]} ${word}`)); };
  return share(pairs(a), pairs(b));
}
export const SCOUT_MAX_SIMILARITY = 0.35;
/** The same question under two links. */
export const sameScoutAsk = (a: string, b: string) => words(a).length >= 5 && share(new Set(words(a)), new Set(words(b))) >= 0.8;

export const SCOUT_LANGUAGES = ["es", "en", "pt", "fr", "it"] as const;
export type ScoutLanguage = (typeof SCOUT_LANGUAGES)[number];
export const isScoutLanguage = (value: unknown): value is ScoutLanguage => (SCOUT_LANGUAGES as readonly unknown[]).includes(value);
/** His rule: KONG is «the all-in-one app», and with context «the all-in-one nightlife app». Never one more nightlife app, and never of Miami alone. */
const PLAIN_APP = [/(?<!\ball[- ]in[- ]one )\bnightlife (?:app|application|platform)\b/i, /\bmiami(?:['’]s)? (?:all[- ]in[- ]one )?(?:nightlife |party |events? )?app\b/i, /\bapp (?:for|about) (?:the )?(?:miami )?(?:nightlife|parties|clubs)\b/i, /\b(?:an?|one) all[- ]in[- ]one (?:nightlife )?app\b/i, /\b(?:app|aplicación|aplicativo|plataforma) (?:de|da|para|di|per) (?:la |a )?(?:vida nocturna|vida noturna|vita notturna|noche|fiestas?|festas?|sorties|vie nocturne|uscire)/iu, /\bapp de sorties\b/i, /\bapp de miami\b/i, /\buna? app todo en uno\b/i];
export const scoutNamesKongWrong = (text: string) => PLAIN_APP.some(rule => rule.test(text));
/** What a text to a person may not say, whoever wrote it: what was wrong with the first ones that he refused. */
const OWNER_CLAIMS = word("(?:i|we) (?:can )?(?:manage|run|handle|host|organi[sz]e|promote|represent|bring|take|get you|put you|add you|hook you|got you|work (?:with|for)|know the (?:owner|door|promoter)s?)|(?:groups?|guests|clients|parties|tables|events) (?:that )?(?:i|we) (?:manage|run|handle|host|organi[sz]e|bring|take)|(?:my|our) (?:groups?|guest ?-?lists?|parties|party|events?|tables?|clubs?|team|promoters?)|(?:as|i['’]?m) (?:a|your|the) (?:promoter|host|concierge)|(?:manejo|manejamos|organizo|organizamos|llevo|llevamos|represento|promociono|trabajo (?:con|para)|trabajamos con|(?:te|los|las) (?:meto|pongo|anoto|consigo|llevo))|(?:mis?|nuestr[oa]s?) (?:grupos?|listas?|fiestas?|eventos?|mesas?|promotor\\p{L}*)|(?:organizo|levo|trabalho com|coloco vocês|te coloco)|(?:meus?|minhas?|noss[oa]s?) (?:grupos?|listas?|festas?|eventos?)|(?:j['’]organise|je gère|je travaille avec|je vous mets)|(?:mes|nos) (?:groupes?|soirées?|listes?)");
const FREE_WORDS = word("free|for free|gratis|gratuit[oa]?s?|gratuitement|gratuitamente|de graça|sin pagar|sin costo|sem pagar|no cover|no charge|on the house"), ALL_IN_ONE = /all[- ]in[- ]one|todo en uno|tudo em um|tout[- ]en[- ]un|tutto in uno/i;
export const SCOUT_PERSON_WORDS = 50;
const WEEKDAYS: Record<ScoutLanguage, string[]> = { en: ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"], es: ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"], pt: ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"], fr: ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"], it: ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"] };
/** Why an answer to a person may not be proposed, for whoever writes it again; null = it may. `text` is without the disclosure, which already says what KONG is. */
export function scoutPersonProblem(text: string, language: ScoutLanguage, input: { /** The night of KONG that it has to offer; null = none, and then it asks for the date. */ night: { venue: string; weekday: number; list: "ladies" | "everyone" | "men" | null } | null; /** Every place that KONG has: none of the others is named. */ venues: readonly string[]; ask: string }): string | null {
  const { night } = input, has = (name: string, where: string) => { const wanted = plainName(name); return wanted ? ` ${plainName(where)} `.includes(` ${wanted} `) : where.toLowerCase().includes(name.toLowerCase()); }, asks = text.match(/\?/g)?.length ?? 0, lists = /guest\s?-?list|\blistas?\b|lista de invitados|liste d['’]invités/i.test(text);
  if (countWords(text) > SCOUT_PERSON_WORDS) return `pasa de ${SCOUT_PERSON_WORDS} palabras: una sola idea`; if (ALL_IN_ONE.test(text)) return "repite qué es KONG, que ya va dicho delante"; if (FREE_WORDS.test(text)) return "dice «free» o «gratis», que nunca se dice"; if (OWNER_CLAIMS.test(text)) return "dice que él maneja grupos, listas o fiestas, o que mete a la gente: no es verdad"; if (scoutInventsTies(text, language)) return "dice algo que nadie te contó (que lo vio, que lo conoce, que otros ya lo usan)"; if (asks > 1) return "hace más de una pregunta";
  if (!night) { if (input.venues.some(venue => has(venue, text) && !has(venue, input.ask))) return "nombra un sitio sin saber la fecha"; if (lists) return "habla de una lista sin saber la fecha"; return asks === 1 ? null : "tiene que preguntar qué noche"; }
  if (!has(night.venue, text)) return `no nombra el sitio de PLAN (${night.venue})`; if (input.venues.some(venue => venue !== night.venue && !has(venue, night.venue) && !has(night.venue, venue) && has(venue, text) && !has(venue, input.ask))) return "nombra otro sitio que no es el de PLAN";
  if (WEEKDAYS[language].some((day, index) => index !== night.weekday && new RegExp(`(?<![\\p{L}])${day}s?(?![\\p{L}])`, "iu").test(text))) return "dice un día que no es el de PLAN";
  if (lists && !night.list) return "habla de una lista y esa noche no hay ninguna abierta"; if (/complimentary|cortes[ií]a|entrée offerte|omaggio/i.test(text) && !night.list) return "promete entrada de cortesía y esa noche no hay lista"; if (lists && night.list === "ladies" && !/lad(?:y|ies)|women|girls|mujer|chicas|amigas|mulher|meninas|femmes|filles|donne|ragazze/i.test(text)) return "no dice que la lista es para mujeres"; if (lists && night.list === "men" && !/\bmen\b|guys|hombres|chicos|homens|hommes|uomini/i.test(text)) return "no dice que la lista es para hombres"; return null;
}
/** Goes first, in normal words: a reader must not miss who is talking (FUENTES.md). */
export const SCOUT_OWNERSHIP: Record<ScoutLanguage, string> = { es: "Aviso: KONG es mía, la app todo en uno de vida nocturna.", en: "Full disclosure: I own KONG, the all-in-one nightlife app.", pt: "Aviso: sou o dono do KONG, o app tudo em um de vida noturna.", fr: "Je précise : KONG est à moi, l'app tout-en-un pour sortir.", it: "Premetto: KONG è mia, l'app tutto in uno per la sera." };
/** The same to a business that does not know him: who writes, before anything else. */
export const SCOUT_HELLO: Record<ScoutLanguage, string> = { es: "Hola, soy el dueño de KONG, la app todo en uno de vida nocturna.", en: "Hi, I own KONG, the all-in-one nightlife app.", pt: "Olá, sou o dono do KONG, o app tudo em um de vida noturna.", fr: "Bonjour, KONG est mon app, l'app tout-en-un pour sortir.", it: "Ciao, KONG è la mia app, l'app tutto in uno per la sera." };
/** In all, with the greeting. */
export const SCOUT_HELLO_WORDS = 70;
/** «Club Space» and «CLUB SPACE MIAMI» are the same place. */
const plainName = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\b(?:miami|beach|nightclub|the)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
const countWords = (text: string) => text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
const ANSWERS = /^[¡¿\s]*(?:yes|yeah|sure|absolutely|of course|certainly|great question|thanks? (?:you )?(?:for|so)|(?:we|i)(?:['’]d| would) (?:be (?:glad|happy|delighted)|love) to|(?:we|i)(?:['’]re| are|['’]m| am) (?:glad|happy) to|happy to|glad to|start (?:by|with)|begin (?:by|with)|first,? (?:confirm|decide|check)|sí|claro|por supuesto|gracias por|con gusto|encantad[oa]s?|empie(?:za|cen|ce)|lo primero|sim|obrigad[oa] (?:por|pel[oa])|com prazer|comece|oui|bien sûr|merci (?:de|pour)|commencez|certo|grazie per|volentieri|inizi)(?![\p{L}])/iu;
/** What nobody told the machine: that he saw, followed or tried them, that somebody spoke of them, that there are shared clients, or that others like them are already in KONG. */
const CLAIMS: readonly RegExp[] = [
  word("(?:i|we)(?:['’]ve| have|['’]m| am|['’]re| are|['’]d| had)?(?: (?:just|recently|really|always|often|been|also|personally|both|all|once))* (?:saw|seen|see that|notice[d]?|came across|come across|stumbled|found|read|heard|hear|love[d]?|loving|like[d]? (?:your|what)|enjoy(?:ed)?|follow(?:ed|ing)?|used|using|booked|tried|visited|met|spoke|talked|went|been on|admired?|watched|watching|discovered|checked|looked|looking at|browsed|know you|know your|impressed|(?:a )?(?:big |huge )?(?:fans?|followers?)|customers?|clients?)"),
  word("(?:my|our) (?:\\p{L}+ )?(?:friends?|users?|clients?|customers?|guests?|members?|community|partners?|followers?|groups?|people|family|colleagues?|audience)"), word("friends? of (?:mine|ours)|already|(?:companies|businesses|operators|brands|teams|others|places|people|agencies|planners|hosts) (?:like|similar to) (?:yours?|you)|partner(?:ed|ing|s)? with|work(?:ed|ing)? with (?:other|several|many|some|companies|businesses|local)"),
  word("(?:told|telling|recommended|mentioned|suggested)|word of mouth|as (?:we|you) (?:discussed|know|mentioned)|following up|last (?:week|month|year|time|summer|night)|thousands|hundreds|millions|dozens|(?:many|most|lots|plenty) of (?:our|your|the|them|people)|trusted by|most popular|leading|award"), word("your (?:\\p{L}+ )?(?:clients|guests|customers|groups|people) (?:keep|have|always|love|ask|asked|told|tell|use|book)"),
  word("(?:he|hemos|había|habíamos) (?:visto|leído|oído|seguido|probado|usado|encontrado|conocido|escuchado|notado)|vi|vimos|noté|leí|leímos|probé|probamos|usé|usamos|fui|fuimos|estuve|estuvimos|reservé|reservamos|encontré|encontramos|descubrí|descubrimos|sigo|seguimos|siguiendo|conozco|conocemos|admiro|admiramos|me (?:encant|gust|impresion|hablaron|recomend|cont)\\p{L}*|nos (?:encant|gust|impresion|hablaron|recomend|cont|pregunt|piden)\\p{L}*"),
  word("(?:mis?|nuestr[oa]s?) (?:\\p{L}+ )?(?:amig|usuari|client|grup|soci|aliad|miembr|hu[eé]sped|seguidor|comunidad|gente|famili)\\p{L}*|ya (?:trabaj|colabor|tenemos|us[ao]|reserv|est[aá]n|hay|son|conoc)\\p{L}*|trabajamos con|colaboramos con|(?:empresas|negocios|compañías|agencias|otros|otras) como (?:la |el |los |las )?(?:suy|tuy|vuestr|ustedes|vosotr|tú)\\p{L}*|(?:miles|cientos|decenas|muchos|muchas) de|sus (?:clientes|grupos|huéspedes) (?:ya|nos|siempre|usan|piden)"),
  word("(?:tenho|temos) (?:visto|acompanhado|usado)|acompanho|acompanhamos|conheço|conhecemos|adorei|adoramos|amei|encontrei|descobri|usei|li|(?:me|nos) (?:falaram|recomendaram|contaram|indicaram)|(?:meus?|minhas?|noss[oa]s?) (?:\\p{L}+ )?(?:amig|usuári|client|grup|parceir|membr|hóspede|seguidor|comunidade|gente)\\p{L}*|já (?:trabalh|colabor|temos|us[ao]|reserv|est[aã]o|são)\\p{L}*|trabalhamos com|empresas como (?:a )?(?:sua|vocês)|(?:milhares|centenas|muitos|muitas) de"),
  word("(?:j['’]ai|nous avons|on a)(?: \\p{L}+)? (?:vu|lu|découvert|adoré|aimé|trouvé|suivi|utilisé|essayé|remarqué|entendu)|je (?:vous suis|suis votre|suis vos|connais|vous connais)|nous (?:vous suivons|connaissons)|(?:mes|nos|notre) (?:\\p{L}+ )?(?:utilisat|client|ami|group|partenair|membr|abonné|communauté)\\p{L}*|déjà|(?:travaillons|collaborons) avec|(?:entreprises|sociétés) comme (?:la )?(?:vôtre|vous)|(?:m['’]a|m['’]ont|nous a|nous ont) (?:parlé|recommandé)|(?:milliers|centaines|beaucoup) de"),
  word("(?:ho|abbiamo)(?: \\p{L}+)? (?:visto|letto|scoperto|trovato|usato|provato|seguito|notato|sentito)|(?:vi|ti) (?:seguo|seguiamo|conosco)|seguo|conosco|conosciamo|adoro|(?:miei|mie|nostri|nostre|nostra) (?:\\p{L}+ )?(?:amic|utent|client|grupp|partner|membr|ospit|community)\\p{L}*|già|(?:lavoriamo|collaboriamo) con|(?:aziende|imprese) come (?:la )?(?:vostra|voi)|(?:mi|ci) hanno (?:parlato|consigliato)|(?:migliaia|centinaia|molti|molte) di"),
];
/** «Vi» and «li» are ordinary words in Italian. */
export const scoutInventsTies = (text: string, language?: ScoutLanguage) => { const plain = (language === "it" ? text.replace(/(?<![\p{L}])(?:vi(?! (?:seguo|seguiamo|conosco))|li)(?![\p{L}])/giu, " ") : text).replace(/\s+/g, " "); return CLAIMS.some(rule => rule.test(plain)); };
/** Why a first message to a business may not be proposed, for whoever writes it again; null = it may. `text` is without the greeting. */
export function scoutHelloProblem(text: string, language: ScoutLanguage): string | null {
  const asks = text.match(/\?/g)?.length ?? 0; if (ANSWERS.test(text)) return "suena a respuesta, y ellos no te han escrito: es el primer contacto"; if (scoutInventsTies(text, language)) return "decía algo que nadie te contó (que los viste, los sigues o los conoces, clientes en común o socios que ya hay)"; if (countWords(`${SCOUT_HELLO[language]} ${text}`) > SCOUT_HELLO_WORDS) return `pasa de ${SCOUT_HELLO_WORDS} palabras en total`; return asks !== 1 || !/\?\s*$/.test(text) ? "tiene que acabar en una sola pregunta" : null;
}

export const scoutLink = (code: string) => `https://kongnightlife.com/?s=${code}`;

const PROMISE = /(?<![\p{L}])(?:gratis|gratuit[oa]?s?|free|descuentos?|desconto|discounts?|réduction|sconto|garantiz\p{L}*|guarante\p{L}*|garant\p{L}*|promo\p{L}*|vip|open bar|barra libre|reembols\p{L}*|refunds?|mejor precio|best price|sin fila|skip the line)(?![\p{L}])/giu;
const MONEY = /[$€£]|(?<![\p{L}])(?:usd|dólares|dollars|bucks|euros?|reais)(?![\p{L}])/iu;
const PROPER_OK = new Set("kong miami florida fort lauderdale i i'm i'd i'll i've january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday estados unidos united states new".split(" "));
/** Why a machine-written text may not be proposed; null = it may. Facts come only from the approved sheet, or from the question itself. */
export function scoutDraftProblem(text: string, input: { facts: readonly string[]; ask: string; max?: number }): string | null {
  if (text.length < 60 || text.length > (input.max ?? 900)) return "LARGO";
  if (/https?:|www\.|[\w-]+\.(?:com|net|org|app|io)\b|@\w/i.test(text)) return "ENLACE_AJENO";
  if (scoutNamesKongWrong(text)) return "NOMBRE_DE_KONG";
  const facts = input.facts.join(" \n ").toLowerCase(), known = `${facts} ${input.ask.toLowerCase()}`;
  // A price is only ever a price of the sheet, never one that came with the question.
  for (const sentence of text.split(/[.!?\n]+/)) if (MONEY.test(sentence)) for (const match of sentence.matchAll(/\d+(?:[.,]\d+)*/g)) if (!new RegExp(`(?<!\\d)${match[0].replace(/[.,]/g, "\\$&")}(?!\\d)`).test(facts)) return "PRECIO_INVENTADO";
  for (const match of text.matchAll(/\d+(?:[.,:]\d+)*/g)) if (!new RegExp(`(?<!\\d)${match[0].replace(/[.,]/g, "\\$&")}(?!\\d)`).test(known)) return "CIFRA_INVENTADA";
  for (const match of text.matchAll(PROMISE)) if (!facts.includes(match[0].toLowerCase())) return "PROMESA_INVENTADA";
  const names = new Set(known.replace(/’/g, "'").match(/[\p{L}']+/gu) ?? []);
  for (const sentence of text.replace(/’/g, "'").split(/[.!?:;\n¡¿"“”()]+/)) for (const [index, word] of (sentence.trim().match(/[\p{L}']+/gu) ?? []).entries()) if (index && /^\p{Lu}/u.test(word) && !PROPER_OK.has(word.toLowerCase()) && !names.has(word.toLowerCase())) return "NOMBRE_INVENTADO";
  return null;
}
/** An edited text as an example of how the owner writes: no names, numbers, links or contact data. */
export const scoutStyleExample = (text: string, facts: readonly string[]) => { const known = new Set(facts.join(" ").toLowerCase().match(/[\p{L}']+/gu) ?? []);
  return redactScoutText(text, 1200).replace(/\d+/g, "#").split(/(?<=[.!?\n])\s+/).map(sentence => sentence.split(" ").map((word, index) => index && /^[¡¿("“]*\p{Lu}/u.test(word) && !PROPER_OK.has(word.toLowerCase().replace(/[^\p{L}']/gu, "")) && !known.has(word.toLowerCase().replace(/[^\p{L}']/gu, "")) ? "…" : word).join(" ")).join(" ").slice(0, 400); };

export type ScoutDimension = "fuente" | "grupo" | "frase" | "idioma" | "ciudad" | "viaje";
export type ScoutTraits = Partial<Record<ScoutDimension, string>>;
export type ScoutTeamPost = { id: string; name: string; job: string; state: "trabajando" | "problema" | "parado" | "sin datos"; result: string; result_at: string | null };
export type ScoutRunView = { day_miami: string; started_at: string; finished_at: string | null; state: string; sources: ScoutSourceResult[] };
const TEAM = [["buscador", "Buscador", "Busca grupos que vienen a Miami y negocios que los traen."], ["redactor", "Redactor", "Escribe una respuesta distinta para los mejores. Nada sale sin tu toque."], ["mensajero", "Mensajero", "Te manda el reporte del día."]] as const;
/** The team as the office shows it: only what the stored rounds prove. */
export function scoutTeam(input: { run: ScoutRunView | null; drafts: number; draftsWhy: string | null; message: { at: string; state: "sent" | "refused" | "unknown" } | null; now: number }): ScoutTeamPost[] {
  const { run, now } = input, recent = (at: string | null) => !!at && now - Date.parse(at) < 26 * 3_600_000, touched = run?.finished_at ?? run?.started_at ?? null;
  const ok = run?.sources.filter(row => row.state === "checked") ?? [], bad = run?.sources.filter(row => row.state === "blocked" || row.state === "failed") ?? [];
  const posts: Array<Pick<ScoutTeamPost, "state" | "result" | "result_at">> = [
    !run ? { state: "sin datos", result: "Todavía no ha hecho ninguna ronda.", result_at: null } : !recent(touched) ? { state: "parado", result: "Lleva más de un día sin hacer una ronda.", result_at: touched }
      : bad.length && !ok.length ? { state: "problema", result: `No pudo revisar: ${bad.map(row => `${row.source} (${row.reason})`).join("; ")}.`, result_at: touched }
      : ok.length ? { state: "trabajando", result: `Revisó ${ok.length} ${ok.length === 1 ? "fuente" : "fuentes"}.`, result_at: touched } : run.state === "corriendo" ? { state: "trabajando", result: "Está haciendo la ronda de hoy.", result_at: touched } : { state: "parado", result: "No revisó ninguna fuente.", result_at: touched },
    input.draftsWhy ? { state: "parado", result: input.draftsWhy, result_at: touched } : !run ? { state: "sin datos", result: "Todavía no ha escrito nada.", result_at: null } : { state: "trabajando", result: `${input.drafts} ${input.drafts === 1 ? "borrador espera" : "borradores esperan"} tu toque.`, result_at: touched },
    !input.message ? { state: "sin datos", result: "Todavía no ha mandado ningún reporte.", result_at: null } : input.message.state === "sent" ? { state: recent(input.message.at) ? "trabajando" : "parado", result: "Mandó el último reporte.", result_at: input.message.at }
      : { state: "problema", result: input.message.state === "refused" ? "El último reporte no pudo salir; se intenta otra vez." : "No sé si el último reporte llegó; no se repite.", result_at: input.message.at },
  ];
  return TEAM.map(([id, name, job], index) => ({ id: `scouts-${id}`, name, job, ...posts[index] }));
}
const COMMON: Record<ScoutLanguage, string> = { es: "el los las que para con una somos vamos voy donde dónde cual algun alguien recomiendan hola y del muy mi quiero queremos ir en", en: "the and for with we are going where any anyone looking is to my our of recommendations hi who can what which has have there best good club tonight this weekend", pt: "os as que para com uma somos vamos vou onde qual alguém não olá e do da em você vocês queremos meu minha tem", fr: "le les des pour avec une nous allons où quel bonjour et du mon ma je on est à", it: "il gli che per con una siamo andiamo dove quale ciao e del della mio mia di sono cerchiamo" };
/** The language of a pasted text, by its commonest words. Null when it is not clear. */
export function detectScoutLanguage(text: string): ScoutLanguage | null {
  const list = text.toLowerCase().match(/[\p{L}]+/gu) ?? [], points = SCOUT_LANGUAGES.map(language => { const known = new Set(COMMON[language].split(" ")); return { language, n: list.filter(word => known.has(word)).length }; }).sort((a, b) => b.n - a.n);
  return points[0].n >= 1 && points[0].n > points[1].n ? points[0].language : /[ñ¿¡]/.test(text) ? "es" : /[ãõ]/.test(text) ? "pt" : null;
}
