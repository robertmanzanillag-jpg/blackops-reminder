// The kinds of video of "Redes KONG" and how they are compared. Pure rules, no AI and no chance. Each network is judged apart,
// with what it really said: a number that it did not give is unknown and never a zero.
import { KONG_FORMAT_NAME, KONG_FORMATS, KONG_NETWORK_NAME, KONG_SOCIAL_NETWORKS, type KongFormat, type KongMetrics, type KongNetwork, type KongWorking } from "@shared/kong-social";

const DAY = 24 * 3_600_000;
type Video = (typeof KONG_FORMATS)[number];
/** Posts measured of one kind before it can be compared, and how much better the winner has to be. */
export const KONG_MIN_SAMPLES = 6, KONG_MIN_LIFT = 1.2;
/** Only what came out lately counts: what people like changes. */
export const KONG_STANDING_DAYS = 42;
/** One that led once and has not been tried for this long is tried again before the others. */
export const KONG_RETEST_DAYS = 21;
export type KongLeads = Partial<Record<KongNetwork, KongFormat>>;
export const kongMedian = (values: readonly number[]) => { const sorted = [...values].sort((a, b) => a - b), half = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2; };

// ---- What the results say ----
type Reading = NonNullable<KongMetrics[KongNetwork]>;
/** One post in one network. `fair`: nothing else of it was being tried, so it can be compared. */
export type KongSample = { network: KongNetwork; format: KongFormat; at: number; reading: Reading | null | undefined; fair?: boolean };
const SIGNALS: { weight: number; of: (row: Reading) => number | null | undefined }[] = [
  { weight: 1, of: row => row.views }, { weight: 0.5, of: row => row.watchPart }, { weight: 0.25, of: row => typeof row.shares === "number" && row.views ? row.shares / row.views : null }, { weight: 0.25, of: row => typeof row.clicks === "number" && row.views ? row.clicks / row.views : null },
];
const known = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);
const quoted = (format: KongFormat) => `«${KONG_FORMAT_NAME[format]}»`, times = (value: number) => value.toLocaleString("es-US", { maximumFractionDigits: 1 });
/**
 * How each kind does in each network, against what is normal there. Views always count; how much of the video people watched, shares and
 * clicks count only where the network gives them for every kind that is compared. `leads`: who led until now; it stays unless another one is clearly better.
 */
export function kongStanding(samples: readonly KongSample[], now: number, leads: KongLeads): KongWorking[] {
  return KONG_SOCIAL_NETWORKS.map(network => {
    const rows = samples.filter(row => row.network === network && row.at <= now && row.at > now - KONG_STANDING_DAYS * DAY), read = rows.filter((row): row is KongSample & { reading: Reading } => row.fair !== false && known(row.reading?.views));
    const formats = ([...KONG_FORMATS, "photo"] as KongFormat[]).flatMap(format => { const posts = rows.filter(row => row.format === format).length, views = read.filter(row => row.format === format).map(row => row.reading.views!); return posts ? [{ format, posts, measured: views.length, views: views.length ? kongMedian(views) : null }] : []; });
    const race = formats.filter(row => row.format !== "photo"), ready = race.filter(row => row.measured >= KONG_MIN_SAMPLES).map(row => row.format), before = leads[network], name = KONG_NETWORK_NAME[network]; let lead: KongFormat | null = null, text: string;
    const of = (format: KongFormat) => read.filter(row => row.format === format).map(row => row.reading), signals = SIGNALS.filter(signal => ready.every(format => of(format).filter(row => known(signal.of(row))).length >= KONG_MIN_SAMPLES));
    // Every kind weighs the same in what is normal, so the one that goes out most does not decide it.
    const normal = signals.map(signal => kongMedian(ready.map(format => kongMedian(of(format).map(signal.of).filter(known))))), total = signals.reduce((sum, signal, i) => sum + (normal[i] > 0 ? signal.weight : 0), 0);
    const score = (format: KongFormat) => total ? Math.exp(signals.reduce((sum, signal, i) => normal[i] > 0 ? sum + signal.weight * Math.log(Math.max(0.05, kongMedian(of(format).map(signal.of).filter(known)) / normal[i])) : sum, 0) / total) : 1;
    const order = ready.map(format => ({ format, score: score(format) })).sort((a, b) => b.score - a.score), [best, second] = order, old = order.find(row => row.format === before);
    if (ready.length >= 2) lead = old ? best.score / old.score >= KONG_MIN_LIFT ? best.format : old.format : best.score / second.score >= KONG_MIN_LIFT ? best.format : null; else if (old) lead = old.format;
    const most = Math.max(0, ...race.map(row => row.measured));
    if (!rows.length) text = "Todavía no ha salido nada en estas semanas."; else if (!race.length) text = "Solo han salido fotos, que van aparte: todavía no hay videos para comparar.";
    else if (lead) { const mine = order.find(row => row.format === lead)!, others = order.filter(row => row.format !== lead); text = others.length ? `Va mejor ${quoted(lead)}${mine.score > others[0].score ? `: ${times(mine.score / others[0].score)} veces lo que ${quoted(others[0].format)}` : ""}. Lleva la mayoría de los huecos y el resto sigue probando otros.` : `${quoted(lead)} iba mejor y sigue delante mientras se vuelven a probar los otros.`; }
    else if (ready.length >= 2) text = `Todavía no hay una diferencia clara entre ${ready.map(quoted).join(" y ")}.`;
    else text = `Todavía es pronto: hacen falta ${KONG_MIN_SAMPLES} publicaciones medidas de dos formatos o más, y el que más tiene en ${name} lleva ${most}.`;
    return { network, formats, lead, text };
  });
}

// ---- What is tried next ----
/** One video that already has a place in that lane. `hour`: which of the slots of the day. */
export type KongUse = { format: KongFormat; at: number; weekOf: string; hour: number; club: string; weekend: boolean };
/** One of every four slots goes on trying others when there is a winner. Four and the three slots of a day take turns, so it meets every hour. */
export const kongExplores = (turn: number) => turn % 4 === 3;
/** The network that decides in this slot: YouTube and Facebook share a file, so they take turns. */
export const kongInCharge = (networks: readonly KongNetwork[], turn: number) => networks[Math.floor(turn / 4) % networks.length];
/** Which kind goes in this slot. `able`: the ones that can be made for it. */
export function chooseKongFormat(slot: Omit<KongUse, "format">, able: readonly KongFormat[], uses: readonly KongUse[], turn: number, lead: KongFormat | null, led: readonly KongFormat[]): KongFormat {
  if (lead && able.includes(lead) && !kongExplores(turn)) return lead;
  const rest = able.filter(format => format !== lead), from = lead ? uses.filter(use => use.at > slot.at - 28 * DAY && use.at < slot.at + 28 * DAY) : uses.filter(use => use.weekOf === slot.weekOf); if (!rest.length) return able[0];
  const last = (format: KongFormat) => Math.max(-Infinity, ...uses.filter(use => use.format === format && use.at < slot.at).map(use => use.at));
  if (lead) { const old = rest.filter(format => led.includes(format) && last(format) <= slot.at - KONG_RETEST_DAYS * DAY).sort((a, b) => last(a) - last(b))[0]; if (old) return old; }
  // The same number of each one and, among equals, the one that this hour, this club and this kind of day have seen least.
  const cost = (format: KongFormat) => from.filter(use => use.format === format).reduce((sum, use) => sum + 4 + (use.hour === slot.hour ? 3 : 0) + (use.club === slot.club ? 2 : 0) + (use.weekend === slot.weekend ? 1 : 0), 0);
  // A real video or a list fits in few slots: between equals they go first. The rest take turns.
  const turns = KONG_FORMATS.filter(format => format !== "club" && format !== "list"), place = (format: KongFormat) => format === "club" ? -2 : format === "list" ? -1 : (turns.indexOf(format as Video & typeof turns[number]) - turn % turns.length + turns.length) % turns.length;
  return [...rest].sort((a, b) => cost(a) - cost(b) || place(a) - place(b))[0];
}
/** Which of the pieces of one lane and week that still wait for him could take another kind, so that the week has a bit of each. Empty when it already has. */
export function mixKongFormats<T>(waiting: readonly T[], others: readonly KongFormat[]): { piece: T; format: KongFormat }[] {
  const mix: KongFormat[] = ["animated", "still", "short", "hook"], count = (format: KongFormat) => others.filter(one => one === format).length + (format === "animated" ? waiting.length : 0);
  if (count("animated") - Math.min(...mix.slice(1).map(count)) < 2) return []; return waiting.flatMap((piece, index) => index % mix.length ? [{ piece, format: mix[index % mix.length] }] : []);
}
