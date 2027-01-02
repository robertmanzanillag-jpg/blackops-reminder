// The kinds of video of "Redes KONG" and how they are compared. Pure rules, no AI and no chance. Each network is judged apart,
// with what it really said: a number that it did not give is unknown and never a zero.
import { KONG_WEEK_DESIGN, KONG_WEEK_DESIGNS, type KongDesignStanding, type KongWeekDesign, type KongSound, KONG_FORMAT_NAME, KONG_FORMATS, KONG_NETWORK_NAME, KONG_SOCIAL_NETWORKS, type KongFormat, type KongMetrics, type KongNetwork, type KongWorking } from "@shared/kong-social";

const DAY = 24 * 3_600_000;
type Video = (typeof KONG_FORMATS)[number];
/** Posts measured of one kind before anything is said of it, and how much better the first one has to be. That is only "por ahora parece": with six, luck alone gives one often. */
export const KONG_MIN_SAMPLES = 6, KONG_MIN_LIFT = 1.2;
/** Posts of each of the two before one is the winner. And the difference has to be larger than what luck does between two that are the same (one time in forty). */
export const KONG_SURE_SAMPLES = 14, KONG_SURE_Z = 1.96;
/** Only what came out lately counts: what people like changes. */
export const KONG_STANDING_DAYS = 42;
/** One that led once and has not been tried for this long is tried again before the others. */
export const KONG_RETEST_DAYS = 21;
export type KongLeads = Partial<Record<KongNetwork, KongFormat>>;
export const kongMedian = (values: readonly number[]) => { const sorted = [...values].sort((a, b) => a - b), half = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2; };

// ---- What the results say ----
type Reading = NonNullable<KongMetrics[KongNetwork]>;
/** One post in one network. `fair`: nothing else of it was being tried, so it can be compared. */
export type KongSample = { network: KongNetwork; format: KongFormat; at: number; reading: Reading | null | undefined; fair?: boolean; sound?: KongSound };
const SIGNALS: { weight: number; of: (row: Reading) => number | null | undefined }[] = [
  { weight: 1, of: row => row.views }, { weight: 0.5, of: row => row.watchPart }, { weight: 0.25, of: row => typeof row.shares === "number" && row.views ? row.shares / row.views : null }, { weight: 0.25, of: row => typeof row.clicks === "number" && row.views ? row.clicks / row.views : null },
];
const known = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);
const quoted = (format: KongFormat) => `«${KONG_FORMAT_NAME[format]}»`, times = (value: number) => value.toLocaleString("es-US", { maximumFractionDigits: 1 });
/** How far apart two groups of posts are, by their order and not by their size: one post that went everywhere does not decide. */
export function kongApart(a: readonly number[], b: readonly number[]): number {
  const all = [...a, ...b].sort((x, y) => x - y), rank = (value: number) => (all.indexOf(value) + all.lastIndexOf(value)) / 2 + 1, n = all.length, equal = [...new Set(all)].reduce((sum, value) => { const t = all.lastIndexOf(value) - all.indexOf(value) + 1; return sum + t ** 3 - t; }, 0);
  const u = a.reduce((sum, value) => sum + rank(value), 0) - a.length * (a.length + 1) / 2, spread = Math.sqrt(a.length * b.length / 12 * (n + 1 - equal / (n * (n - 1)))); return spread > 0 ? (u - a.length * b.length / 2) / spread : 0;
}
/** `lead`: the one that won. `hint`: the one that only seems better for now. */
export type KongPlace = { lead: KongFormat | null; hint: KongFormat | null };
/**
 * How each kind does in each network, against what is normal there. Views always count; how much of the video people watched, shares and
 * clicks count only where the network gives them for every kind that is compared. `leads`: who had won until now; it stays unless another one seems better.
 */
export function kongStanding(samples: readonly KongSample[], now: number, leads: KongLeads): (KongWorking & KongPlace)[] {
  return KONG_SOCIAL_NETWORKS.map(network => {
    const rows = samples.filter(row => row.network === network && row.at <= now && row.at > now - KONG_STANDING_DAYS * DAY), read = rows.filter((row): row is KongSample & { reading: Reading } => row.fair !== false && known(row.reading?.views));
    const formats = ([...KONG_FORMATS, "photo"] as KongFormat[]).flatMap(format => { const posts = rows.filter(row => row.format === format).length, views = read.filter(row => row.format === format).map(row => row.reading.views!); return posts ? [{ format, posts, measured: views.length, views: views.length ? kongMedian(views) : null }] : []; });
    const race = formats.filter(row => row.format !== "photo"), ready = race.filter(row => row.measured >= KONG_MIN_SAMPLES).map(row => row.format), before = leads[network], name = KONG_NETWORK_NAME[network]; let lead: KongFormat | null = null, hint: KongFormat | null = null, text: string;
    const of = (format: KongFormat) => read.filter(row => row.format === format).map(row => row.reading), signals = SIGNALS.filter(signal => ready.every(format => of(format).filter(row => known(signal.of(row))).length >= KONG_MIN_SAMPLES));
    // Every kind weighs the same in what is normal, so the one that goes out most does not decide it.
    const normal = signals.map(signal => kongMedian(ready.map(format => kongMedian(of(format).map(signal.of).filter(known)))));
    const against = (value: (signal: typeof SIGNALS[number]) => number | null | undefined) => { let sum = 0, total = 0; signals.forEach((signal, i) => { const is = value(signal); if (normal[i] > 0 && known(is)) { sum += signal.weight * Math.log(Math.max(0.05, is / normal[i])); total += signal.weight; } }); return total ? Math.exp(sum / total) : 1; };
    const score = (format: KongFormat) => against(signal => kongMedian(of(format).map(signal.of).filter(known))), each = (format: KongFormat) => of(format).map(row => against(signal => signal.of(row)));
    const order = ready.map(format => ({ format, score: score(format) })).sort((a, b) => b.score - a.score), [best, second] = order, old = order.find(row => row.format === before), many = (format: KongFormat) => race.find(row => row.format === format)!.measured >= KONG_SURE_SAMPLES;
    const better = (a: typeof best, b: typeof best) => a.score / b.score >= KONG_MIN_LIFT, sure = (a: typeof best, b: typeof best) => better(a, b) && many(a.format) && many(b.format) && kongApart(each(a.format), each(b.format)) >= KONG_SURE_Z;
    if (ready.length >= 2) { const rival = old && old !== best ? old : second; if (old && !better(best, old)) lead = old.format; else if (old !== best && sure(best, rival)) lead = best.format; else if (better(best, rival)) hint = best.format; } else if (old) lead = old.format;
    // The views in plain numbers. Against none there is no "times".
    const more = (a: KongFormat, b: KongFormat) => { const [x, y] = [a, b].map(format => race.find(row => row.format === format)!.views!); return y > 0 && x / y >= KONG_MIN_LIFT ? `, con ${times(x / y)} veces sus vistas` : ""; };
    const most = Math.max(0, ...race.map(row => row.measured)), next = order.find(row => row.format !== (lead ?? hint));
    if (!rows.length) text = "Todavía no ha salido nada en estas semanas."; else if (!race.length) text = "Solo han salido fotos, que van aparte: todavía no hay videos para comparar.";
    else if (lead) text = !next ? `${quoted(lead)} iba mejor y sigue delante mientras se vuelven a probar los otros.` : better(order.find(row => row.format === lead)!, next) ? `Va mejor ${quoted(lead)} que ${quoted(next.format)}${more(lead, next.format)}. Lleva la mayoría de los huecos y el resto sigue probando otros.` : `${quoted(lead)} ganó antes y sigue en la mayoría de los huecos, pero ahora no hay una diferencia clara con ${quoted(next.format)}.`;
    else if (hint) text = `Por ahora parece que va mejor ${quoted(hint)} que ${quoted(next!.format)}${more(hint, next!.format)}. Todavía puede ser casualidad: lleva la mitad de los huecos hasta comprobarlo.`;
    else if (ready.length >= 2) text = `Todavía no hay una diferencia clara entre ${ready.map(quoted).join(" y ")}.`;
    else text = `Todavía es pronto: hacen falta ${KONG_MIN_SAMPLES} publicaciones medidas de dos formatos o más, y el que más tiene en ${name} lleva ${most}.`;
    return { network, formats, lead, hint, text };
  });
}

/** Instagram without a song against with it, by the same rules. The still photo only goes with a song, so it is left out of both sides. */
export function kongSoundStanding(samples: readonly KongSample[], now: number): NonNullable<KongWorking["sound"]> {
  const rows = samples.filter(row => row.network === "instagram" && row.sound && row.format !== "week" /* it has its own music */ && row.at <= now && row.at > now - KONG_STANDING_DAYS * DAY), name = { none: "sin canción", song: "con la canción del DJ" }, read = (sound: KongSound) => rows.filter(row => row.sound === sound && row.fair !== false && row.format !== "still" && row.format !== "week" && known(row.reading?.views)).map(row => row.reading!.views!);
  const arms = (["none", "song"] as const).map(sound => { const views = read(sound); return { sound, posts: rows.filter(row => row.sound === sound).length, measured: views.length, views: views.length ? kongMedian(views) : null }; }), [best, other] = [...arms].sort((a, b) => (b.views ?? -1) - (a.views ?? -1)), least = Math.min(...arms.map(arm => arm.measured)), more = other.views ? `, con ${times(best.views! / other.views)} veces sus vistas` : "";
  const text = least < KONG_MIN_SAMPLES ? `Todavía es pronto para saber si va mejor con canción o sin ella: hacen falta ${KONG_MIN_SAMPLES} publicaciones medidas de cada una.` : !(best.views! > 0) || best.views! < other.views! * KONG_MIN_LIFT ? "Todavía no hay una diferencia clara entre con canción y sin ella."
    : least >= KONG_SURE_SAMPLES && kongApart(read(best.sound), read(other.sound)) >= KONG_SURE_Z ? `Va mejor ${name[best.sound]}${more}.` : `Por ahora parece que va mejor ${name[best.sound]}${more}. Todavía puede ser casualidad.`;
  return { arms, text };
}

/** The looks of the agenda are few posts each week, so they are judged in all the networks together and over more time. Each post counts once: against what is normal for an agenda in its network, as an average of the networks where it went out. */
export const KONG_DESIGN_DAYS = 120;
export function kongDesignStanding(samples: readonly { id: string; design: KongWeekDesign; network: KongNetwork; at: number; views: number | null | undefined; fair?: boolean }[], now: number): KongDesignStanding {
  const rows = samples.filter(row => row.at <= now && row.at > now - KONG_DESIGN_DAYS * DAY), read = rows.filter(row => row.fair !== false && known(row.views)), normal = new Map(KONG_SOCIAL_NETWORKS.map(network => { const views = read.filter(row => row.network === network).map(row => row.views!); return [network, views.length ? kongMedian(views) : 0]; }));
  const scores = (design: KongWeekDesign) => { const mine = read.filter(row => row.design === design && normal.get(row.network)! > 0); return [...new Set(mine.map(row => row.id))].map(id => { const each = mine.filter(row => row.id === id).map(row => row.views! / normal.get(row.network)!); return each.reduce((sum, value) => sum + value, 0) / each.length; }); };
  const all = KONG_WEEK_DESIGNS.map(design => ({ design, posts: new Set(rows.filter(row => row.design === design).map(row => row.id)).size, scores: scores(design) })), arms = all.map(({ design, posts, scores }) => ({ design, posts, measured: scores.length })), ready = all.filter(arm => arm.scores.length >= KONG_MIN_SAMPLES).map(arm => ({ ...arm, middle: kongMedian(arm.scores) })).sort((a, b) => b.middle - a.middle), [best, next] = ready, name = (design: KongWeekDesign) => `«${KONG_WEEK_DESIGN[design].name}»`;
  // All five first: one that has hardly gone out could still be the best.
  if (ready.length < KONG_WEEK_DESIGNS.length) return { arms, lead: null, sure: false, text: `Todavía es pronto para decir qué diseño va ganando: hacen falta ${KONG_MIN_SAMPLES} publicaciones medidas de cada uno.` }; if (!(best.middle > 0) || best.middle < next.middle * KONG_MIN_LIFT) return { arms, lead: null, sure: false, text: `Todavía no hay una diferencia clara: el que va delante es ${name(best.design)}, por muy poco.` };
  const sure = Math.min(best.scores.length, next.scores.length) >= KONG_SURE_SAMPLES && kongApart(best.scores, next.scores) >= KONG_SURE_Z, more = next.middle > 0 ? `, con ${times(best.middle / next.middle)} veces las vistas de ${name(next.design)}` : ""; return { arms, lead: best.design, sure, text: sure ? `Va ganando ${name(best.design)}${more}.` : `Por ahora parece que va mejor ${name(best.design)}${more}. Todavía puede ser casualidad.` };
}

// ---- What is tried next ----
/** One video that already has a place in that lane. `hour`: which of the slots of the day. */
export type KongUse = { format: KongFormat; at: number; weekOf: string; hour: number; club: string; weekend: boolean; sound?: KongSound };
/** One of every four slots goes on trying others when there is a winner, and one of every two while it only seems so. Both numbers take turns with the three slots of a day, so it meets every hour. */
export const kongExplores = (turn: number, sure = true) => sure ? turn % 4 === 3 : turn % 2 === 1;
/** The network that decides in this slot: YouTube and Facebook share a file, so they take turns. */
export const kongInCharge = (networks: readonly KongNetwork[], turn: number) => networks[Math.floor(turn / 4) % networks.length];
/** Which kind goes in this slot. `able`: the ones that can be made for it. */
export function chooseKongFormat(slot: Omit<KongUse, "format">, able: readonly KongFormat[], uses: readonly KongUse[], turn: number, lead: KongFormat | null, led: readonly KongFormat[], sure = true): KongFormat {
  if (lead && able.includes(lead) && !kongExplores(turn, sure)) return lead;
  const rest = able.filter(format => format !== lead), from = lead ? uses.filter(use => use.at > slot.at - 28 * DAY && use.at < slot.at + 28 * DAY) : uses.filter(use => use.weekOf === slot.weekOf); if (!rest.length) return able[0];
  const last = (format: KongFormat) => Math.max(-Infinity, ...uses.filter(use => use.format === format && use.at < slot.at).map(use => use.at));
  if (lead) { const old = rest.filter(format => led.includes(format) && last(format) <= slot.at - KONG_RETEST_DAYS * DAY).sort((a, b) => last(a) - last(b))[0]; if (old) return old; }
  // The same number of each one and, among equals, the one that this hour, this club and this kind of day have seen least.
  const cost = (format: KongFormat) => from.filter(use => use.format === format).reduce((sum, use) => sum + 4 + (use.hour === slot.hour ? 3 : 0) + (use.club === slot.club ? 2 : 0) + (use.weekend === slot.weekend ? 1 : 0), 0);
  // A real video or a list fits in few slots: between equals they go first. The rest take turns.
  const turns = KONG_FORMATS.filter(format => format !== "club" && format !== "list" && format !== "week"), place = (format: KongFormat) => format === "week" ? -3 : format === "club" ? -2 : format === "list" ? -1 : (turns.indexOf(format as Video & typeof turns[number]) - turn % turns.length + turns.length) % turns.length;
  return [...rest].sort((a, b) => cost(a) - cost(b) || place(a) - place(b))[0];
}
/** Half of Instagram without a song, by itself, and half with the DJ's, by his hand: as many of each in every week, hour and club. What went out before this was a choice was by hand. */
export function chooseKongSound(slot: Omit<KongUse, "format">, uses: readonly KongUse[], turn: number): KongSound {
  const cost = (sound: KongSound) => uses.filter(use => use.weekOf === slot.weekOf && use.sound === sound && use.format !== "week").reduce((sum, use) => sum + 4 + (use.hour === slot.hour ? 3 : 0) + (use.club === slot.club ? 2 : 0) + (use.weekend === slot.weekend ? 1 : 0), 0), none = cost("none"), song = cost("song");
  return none === song ? turn % 2 ? "song" : "none" : none < song ? "none" : "song";
}
/** Which of the pieces of one lane and week that still wait for him could take another kind, so that the week has a bit of each. Empty when it already has. */
export function mixKongFormats<T>(waiting: readonly T[], others: readonly KongFormat[]): { piece: T; format: KongFormat }[] {
  const mix: KongFormat[] = ["animated", "still", "short", "hook"], count = (format: KongFormat) => others.filter(one => one === format).length + (format === "animated" ? waiting.length : 0);
  if (count("animated") - Math.min(...mix.slice(1).map(count)) < 2) return []; return waiting.flatMap((piece, index) => index % mix.length ? [{ piece, format: mix[index % mix.length] }] : []);
}
