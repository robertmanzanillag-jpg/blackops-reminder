import { kongKindName, kongGroupKey } from "@shared/kong-social";
import { KONG_SOCIAL_NETWORKS, type KongAccount, type KongHandNetwork, type KongMetric, type KongMetrics, type KongNetwork, type KongPiece, type KongPieceState } from "./kong-social-types";

// Words, dates and rules of the "Redes KONG" screen. Every hour is Miami time, also when the phone is in another country.
const ZONE = "America/New_York", HOUR = 3_600_000;
export const UNKNOWN = "no se pudo comprobar";
export const NETWORK_NAME: Record<KongNetwork, string> = { facebook: "Facebook", instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube" };
/** The kind of post in plain words, the same ones of the report. */
export const formatName = (piece: Pick<KongPiece, "kind" | "format" | "design">) => kongKindName(piece);
export { KONG_FORMAT_NAME, KONG_OWN_MUSIC, KONG_WEEK_DESIGN } from "@shared/kong-social";
export const GUESTLIST_NAME = { ladies: "LADIES GUESTLIST (solo mujeres)", everyone: "Guestlist para todos", men: "Guestlist solo para hombres" } as const;
export const STATE: Record<KongPieceState, { name: string; dot: string; text: string }> = {
  waiting_owner: { name: "Espera tu sí", dot: "bg-[#ff9a52]", text: "text-[#ffb98a]" },
  approved: { name: "Aprobada", dot: "bg-[#a274ff]", text: "text-[#c9b2ff]" },
  queued: { name: "Aprobada, en cola", dot: "bg-[#a274ff]", text: "text-[#c9b2ff]" },
  published: { name: "Publicada", dot: "bg-[#4ade80]", text: "text-[#86efac]" },
  failed: { name: "No salió", dot: "bg-[#ff3347]", text: "text-[#ff8b96]" },
  held: { name: "Detenida", dot: "bg-[#ff3347]", text: "text-[#ff8b96]" },
  needs_media: { name: "Falta el archivo", dot: "bg-[#ff3347]", text: "text-[#ff8b96]" },
  draft: { name: "En preparación", dot: "border-2 border-[#777089]", text: "text-[#a9a4b8]" },
  rejected: { name: "Rechazada", dot: "border-2 border-[#777089]", text: "text-[#a9a4b8]" },
};
const METRIC_ONE: Record<KongMetric, string> = { views: "vista", likes: "me gusta", comments: "comentario", shares: "compartido" };
const METRIC_NAME: Record<KongMetric, string> = { views: "vistas", likes: "me gusta", comments: "comentarios", shares: "compartidos" };

const format = (options: Intl.DateTimeFormatOptions) => { const made = new Intl.DateTimeFormat("es-US", { timeZone: ZONE, ...options }); return (at: string | number) => { const time = new Date(at); return Number.isNaN(time.getTime()) ? "fecha desconocida" : made.format(time); }; };
export const hourOf = format({ hour: "numeric", minute: "2-digit" });
const longDay = format({ weekday: "long", day: "numeric", month: "long" });
const shortDay = format({ weekday: "short", day: "numeric", month: "short" });
const parts = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** Value of a datetime-local field, in Miami time. */
export function miamiInput(at: string | number): string {
  const time = new Date(at); if (Number.isNaN(time.getTime())) return "";
  const row = Object.fromEntries(parts.formatToParts(time).map(part => [part.type, part.value]));
  return `${row.year}-${row.month}-${row.day}T${row.hour}:${row.minute}`;
}
export function miamiToIso(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const wanted = Date.parse(`${local}:00Z`); if (Number.isNaN(wanted)) return null;
  let at = wanted;
  for (let turn = 0; turn < 2; turn++) at += wanted - Date.parse(`${miamiInput(at)}:00Z`);
  return new Date(at).toISOString();
}
export const dayOf = (at: string | number) => miamiInput(at).slice(0, 10);
/** Noon in UTC is the same calendar day in Miami. */
const noon = (day: string) => `${day}T12:00:00Z`;
export const addDays = (day: string, days: number) => new Date(Date.parse(noon(day)) + days * 24 * HOUR).toISOString().slice(0, 10);
export const dayName = (day: string) => longDay(noon(day)).replace(",", "");
export const dayMonth = format({ day: "numeric", month: "long" });
export const dayWords = (day: string) => dayMonth(noon(day));
export const weekdayShort = (day: string) => format({ weekday: "short" })(noon(day)).replace(".", "");
export const whenOf = (at: string) => `${shortDay(at)}, ${hourOf(at)}`;
export const pieceName = (piece: KongPiece) => `${dayName(dayOf(piece.slotAt))}, ${hourOf(piece.slotAt)}, ${piece.venue || "sin local"}`;

export const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const list = (words: string[]) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${/^h?i(?!e)/i.test(words.at(-1)!) ? "e" : "y"} ${words.at(-1)}`;
export const networkList = (networks: KongNetwork[]) => list(networks.map(network => NETWORK_NAME[network] ?? network));
export const hashtagText = (tags: string[]) => tags.map(tag => tag.startsWith("#") ? tag : `#${tag}`).join(" ");
export const readHashtags = (text: string) => [...new Set(text.split(/[\s,]+/).map(tag => tag.replace(/^#+/, "")).filter(Boolean).map(tag => `#${tag}`))];
export const destinations = (pieces: KongPiece[]) => KONG_SOCIAL_NETWORKS.map(network => ({ network, pieces: pieces.filter(piece => piece.networks.includes(network)).length, byHand: pieces.filter(piece => hands(piece).some(hand => hand === network)).length })).filter(row => row.pieces);

export const isPast = (piece: KongPiece, now: number) => !(Date.parse(piece.slotAt) > now);
/** It can get a yes: it has its file and its hour is still ahead. An hour gone would mean going out at once. */
export const canApprove = (piece: KongPiece, now: number) => piece.state === "waiting_owner" && !!piece.media && piece.networks.length > 0 && !isPast(piece, now);
export const canChange = (piece: KongPiece) => piece.state !== "published" && piece.state !== "rejected";
/** Everything that would go out: the file and, when it is another one, TikTok's own version. */
export const mediaOf = (piece: KongPiece) => [piece.media, piece.networks.includes("tiktok") ? piece.tiktok?.media : null].filter(media => !!media);
/** Networks of this piece where the owner posts it himself. */
export const hands = (piece: KongPiece) => piece.networks.filter((network): network is KongHandNetwork => network === "tiktok" || (network === "instagram" && !!piece.instagram));
export const scheduledAt = (piece: KongPiece, network: KongHandNetwork) => piece[network]?.scheduledAt ?? null;
export const linkOf = (piece: KongPiece, network: KongHandNetwork) => piece[network]?.url ?? null;
/** Out already, and without the link that lets its numbers be read. Also one that he did not mark before its hour. */
export const linkPending = (piece: KongPiece, now: number) => isPast(piece, now) && (piece.state === "published" || piece.state === "queued" || (piece.state === "held" && /nadie la marcó/.test(piece.heldReason ?? ""))) ? hands(piece).filter(network => !linkOf(piece, network)) : [];
export const scheduledIn = (piece: KongPiece) => hands(piece).filter(network => scheduledAt(piece, network));
export const handPending = (piece: KongPiece) => isApproved(piece) || piece.state === "published" ? hands(piece).filter(network => !scheduledAt(piece, network)) : [];
export const allByHand = (piece: KongPiece) => hands(piece).length === piece.networks.length;
export const aloneNetworks = (piece: KongPiece) => piece.networks.filter(network => !hands(piece).some(hand => hand === network));
/** What the owner pastes in TikTok. */
export const fullText = (piece: KongPiece) => [piece.caption, hashtagText(piece.hashtags)].filter(Boolean).join("\n\n");
/** "Publicar solo" gave it its yes, and it has not gone out yet. */
export const goesAlone = (piece: KongPiece) => isApproved(piece) && piece.approvedBy === "standing";
export const isApproved = (piece: KongPiece) => piece.state === "approved" || piece.state === "queued";
/** Why it does not go out, in plain words. The server says it; without its reason the screen does not make one up. */
export function stoppedReason(piece: KongPiece): string | null {
  if (piece.heldReason) return piece.heldReason;
  if (piece.state === "needs_media") return "Todavía no tiene foto ni video.";
  if (piece.state === "held" || piece.state === "failed") return "La fábrica no dijo el motivo.";
  return null;
}

export type DayGroup = { day: string; inWeek: boolean; pieces: KongPiece[] };
export function byDay(weekOf: string, pieces: KongPiece[]): DayGroup[] {
  const week = Array.from({ length: 7 }, (_, index) => addDays(weekOf, index)), groups = new Map<string, KongPiece[]>(week.map(day => [day, []]));
  for (const piece of pieces) { const day = dayOf(piece.slotAt); groups.set(day, [...groups.get(day) ?? [], piece]); }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([day, rows]) => ({ day, inWeek: week.includes(day),
    pieces: rows.sort((a, b) => Number(a.state === "rejected") - Number(b.state === "rejected") || a.slotAt.localeCompare(b.slotAt) || a.id.localeCompare(b.id)) }));
}

const number = new Intl.NumberFormat("es-US");
export const readNumber = (value: number | null | undefined) => typeof value === "number" && Number.isFinite(value) ? number.format(value) : UNKNOWN;
/** One line per network. What is missing says so: it is never a zero. */
export function metricLines(networks: KongNetwork[], metrics: KongMetrics | undefined) {
  return networks.map(network => {
    const row = metrics?.[network], names = Object.keys(METRIC_NAME) as KongMetric[], known = names.filter(name => typeof row?.[name] === "number"), lost = names.filter(name => !known.includes(name));
    return { network, text: !known.length ? UNKNOWN : known.map(name => `${readNumber(row![name])} ${(row![name] === 1 ? METRIC_ONE : METRIC_NAME)[name]}`).join(", ") + (lost.length ? `. ${list(lost.map(name => METRIC_NAME[name])).replace(/^./, first => first.toUpperCase())}: ${UNKNOWN}` : "") };
  });
}
/** Before its time a reading is still to come. An hour later, with no reading, it could not be made. */
export const readingDue = (piece: KongPiece, hours: number, now: number) => now > Date.parse(piece.slotAt) + (hours + 1) * HOUR;
export const readingAt = (piece: KongPiece, hours: number) => whenOf(new Date(Date.parse(piece.slotAt) + hours * HOUR).toISOString());
export const notConnected = (accounts: KongAccount[], networks: KongNetwork[]) => networks.filter(network => accounts.some(account => account.network === network && !account.connected));

/** Names are compared as the server does: no accents, no capitals, no signs. */
export const plainName = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** "1:30" or "90". Null = that is not a moment of a song. */
export function readMoment(text: string): number | null { const match = /^(?:(\d{1,2}):([0-5]?\d)|(\d{1,4}))$/.exec(text.trim()); if (!match) return null; const seconds = match[3] !== undefined ? Number(match[3]) : Number(match[1]) * 60 + Number(match[2]); return seconds <= 3600 ? seconds : null; }
export const momentText = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** One post with its versions for each network. He looks at it, approves it and counts it once; each version keeps its own hash. */
export type PieceGroup = { key: string; lead: KongPiece; pieces: KongPiece[] };
const place = (piece: KongPiece) => Math.min(...piece.networks.map(network => KONG_SOCIAL_NETWORKS.indexOf(network)));
export function groupPieces(pieces: KongPiece[]): PieceGroup[] {
  const groups = new Map<string, KongPiece[]>();
  // A rejected version stays apart: it is no longer part of what goes out.
  for (const piece of pieces) { const key = `${kongGroupKey(piece)}|${piece.state === "rejected"}`, there = groups.get(key); if (there && !there.some(other => other.networks.some(network => piece.networks.includes(network)))) there.push(piece); else groups.set(there ? `${key}|${piece.id}` : key, [piece]); }
  return [...groups].map(([key, rows]) => { rows.sort((a, b) => place(a) - place(b)); return { key, lead: rows[0], pieces: rows }; });
}
export const groupNetworks = (group: Pick<PieceGroup, "pieces">) => group.pieces.flatMap(piece => piece.networks);
const WEIGHT: KongPieceState[] = ["waiting_owner", "failed", "held", "needs_media", "draft", "approved", "queued", "published", "rejected"];
/** The state that matters most to him, and if the networks do not agree. */
export function groupState(group: PieceGroup): { state: KongPieceState; mixed: boolean } { const states = [...new Set(group.pieces.map(piece => piece.state))].sort((a, b) => WEIGHT.indexOf(a) - WEIGHT.indexOf(b)); return { state: states[0], mixed: new Set(states.map(state => state === "queued" ? "approved" : state)).size > 1 }; }
/** What he has to do something about. */
export const needsOwner = (piece: KongPiece) => piece.state === "waiting_owner";
