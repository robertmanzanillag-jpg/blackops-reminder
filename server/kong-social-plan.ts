// The week of "Redes KONG": which event goes in which slot, with no AI and no chance. It only fills what is empty, so it can
// run again every day: new events come in, and what is already there is not touched.
import { createHash } from "node:crypto";
import { chooseKongFormat, kongExplores, kongInCharge, kongMedian, KONG_MIN_LIFT, KONG_MIN_SAMPLES, type KongLeads, type KongUse } from "./kong-social-formats";
import { kongAddDays, kongCaption, kongCaptionProblems, kongClub, kongDay, kongFacts, kongFormatOf, KONG_SOCIAL_NETWORKS, kongMonday, kongTime, kongWeekend, kongYoutubeTitle, kongYoutubeTitleProblems, type KongEvent, type KongFormat, type KongMetrics, type KongNetwork, type KongSocialItem, type KongSocialKind, type KongSongName, type KongVariable, type KongVariant } from "@shared/kong-social";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** `lane`: v = video for YouTube and Facebook; i = the one for Instagram, apart because its music may be put by hand; t = TikTok's own file; p = flyer photo, only on Facebook. */
export type KongRow = Omit<KongSocialItem, "hash"> & { day: string; lane: string; revision: number; events: KongEvent[]; /** Which layout the picture takes. */ look: number; clipId: string | null; /** Its file carries the DJ's song, from a file of the owner. */ withSong: boolean; byHand: "pending" | "scheduled" | null; /** A post that he made himself: where it is, and when it came out if the network says it. */ posted?: { url: string; ref: string | null; at: string | null } | null };
export type KongDraft = Omit<KongRow, "id" | "revision" | "media" | "media4k" | "withSong" | "instagram" | "tiktok" | "song" | "state" | "byHand" | "posted">;
/** Two names joined by "&" are kept as one act: a song may be known by either of them. */
const isDj = (artist: string, dj: string) => [artist, ...artist.split(/\s+(?:&|and|x)\s+/i)].some(name => kongPlain(name) === kongPlain(dj));
/** The owner's own file of a song, for the nights of that DJ. */
export type KongSong = { id: string; dj: string; startSeconds: number };
/** Without accents, capitals or signs. */
export const kongPlain = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const kongSongFor = (row: Pick<KongRow, "events">, songs: readonly KongSong[]) => { for (const name of row.events.flatMap(event => event.artists)) { const song = songs.find(item => isDj(name, item.dj)); if (song) return song; } return null; };
/** The most played song of the first who plays and whose song is known. */
export const kongSongName = (row: Pick<KongRow, "events">, names: readonly KongSongName[]) => { for (const artist of row.events.flatMap(event => event.artists)) { const name = names.find(item => isDj(artist, item.dj)); if (name) return name; } return null; };
/** TikTok always, and Instagram when its file has no song: the music is added inside the app, so he posts it there. */
export const kongByHand = (row: Pick<KongRow, "networks" | "withSong">) => row.networks.includes("tiktok") || (row.networks.includes("instagram") && !row.withSong);
export type KongClip = { id: string; venue: string; mediaId: string; createdAt: string };
export type KongDefaults = { caption: KongVariant; time: KongVariant };
export const KONG_TIMES: Record<KongVariant, string[]> = { a: ["12:00", "17:00", "20:30"], b: ["13:30", "18:30", "21:45"] };
const PHOTO_TIMES = ["10:30", "15:30"], AHEAD_DAYS = 7, LEAD_MS = HOUR, ROUNDUP_MAX = 4;
const FAMILIES: { lane: "v" | "i" | "t" | "p"; networks: KongNetwork[]; kind: KongSocialKind }[] = [{ lane: "v", networks: ["facebook", "youtube"], kind: "flyer_video" }, { lane: "i", networks: ["instagram"], kind: "flyer_video" }, { lane: "t", networks: ["tiktok"], kind: "flyer_video" }, { lane: "p", networks: ["facebook"], kind: "flyer_photo" }];
/** What does not count for its slot any more. */
export const kongVacant = (row: Pick<KongRow, "state" | "byHand">) => row.state === "rejected" || (row.state === "held" && !row.byHand);
export const KONG_DAILY_MAX = 3;

/** What the owner sees, and nothing else: change any of it and his yes is gone. */
export const kongHash = (row: Pick<KongSocialItem, "caption" | "hashtags" | "youtubeTitle" | "media" | "media4k" | "song" | "networks" | "slotAt">) => createHash("sha256").update(JSON.stringify([row.caption, row.hashtags, row.youtubeTitle, row.media?.sha256 ?? null, row.media4k?.sha256 ?? null, row.song ? [row.song.dj, row.song.title, row.song.searchText] : null, [...row.networks].sort(), new Date(row.slotAt).toISOString()])).digest("hex");
/** The most that a piece may be late. The office's clock comes every quarter of an hour. */
export const KONG_LATE_MS = 55 * 60_000;
/** After this it is no longer worth sending: the night began, or its hour passed. */
export const kongUntil = (row: Pick<KongRow, "slotAt" | "events">) => Math.min(Date.parse(row.slotAt) + KONG_LATE_MS, ...row.events.map(event => Date.parse(event.startsAt)));
/** A flyer post needs a real flyer and somebody who plays. Sold out with no guestlist: there is nothing to go to. */
export const kongPostable = (event: KongEvent) => !!event.flyerUrl && event.artists.length > 0 && !(event.soldOut && !event.guestlistFor);

/** Which of the three hours of the day it has. One that he moved is counted in the nearest. */
const hourOf = (row: Pick<KongRow, "slotAt" | "day">) => { const at = Date.parse(row.slotAt), far = KONG_TIMES.a.map(hour => Math.abs(at - kongTime(row.day, hour))); return far.indexOf(Math.min(...far)); };
const isWeekend = (day: string) => [0, 5, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());
export const kongUse = (row: Pick<KongRow, "kind" | "format" | "slotAt" | "day" | "weekOf" | "events">): KongUse => ({ format: kongFormatOf(row), at: Date.parse(row.slotAt), weekOf: row.weekOf, hour: hourOf(row), club: kongClub(row.events[0].venue).tag, weekend: isWeekend(row.day) });
/** One night of the Friday, one of the Saturday and one of the Sunday of that week, with the same kind of guestlist and, when there are, in three clubs. */
function weekendList(near: readonly KongEvent[], weekOf: string, had: (ids: string[]) => boolean): KongEvent[] | null {
  const night = (event: KongEvent) => kongDay(event.startsAt); let best: { events: KongEvent[]; cost: number } | null = null;
  for (const who of ["ladies", "everyone", null, "men"] as const) { const [fri, sat, sun] = [4, 5, 6].map(add => near.filter(event => event.guestlistFor === who && night(event) === kongAddDays(weekOf, add) && kongClub(event.venue).rank < 20).sort((a, b) => kongClub(a.venue).rank - kongClub(b.venue).rank || a.id.localeCompare(b.id)).slice(0, 8));
    for (const a of fri) for (const b of sat) for (const c of sun) { const events = [a, b, c], cost = (3 - new Set(events.map(event => kongClub(event.venue).tag)).size) * 40 + (who ? 0 : 12) + events.reduce((sum, event) => sum + kongClub(event.venue).rank, 0); if ((!best || cost < best.cost) && !had(events.map(event => event.id))) best = { events, cost }; } }
  return best?.events ?? null;
}
export type KongPlanInput = { now: number; weekOf: string; agenda: readonly KongEvent[]; /** Also the weeks beside it: nothing is repeated across a Monday. */ rows: readonly KongRow[]; clips: readonly KongClip[]; defaults: KongDefaults; testing: KongVariable; /** Who leads in each network, and who led some time. */ leads: KongLeads; led: Partial<Record<KongNetwork, KongFormat[]>>; /** What went out in the weeks before `rows`. */ history: readonly KongRow[]; songs: readonly KongSong[] };
export function planKongWeek(input: KongPlanInput): KongDraft[] {
  const { now, weekOf, defaults, testing } = input, usable = input.agenda.filter(kongPostable), taken: (KongRow | KongDraft)[] = [...input.rows], out: KongDraft[] = [];
  const family = (row: KongRow | KongDraft, lane: string) => row.lane.startsWith(lane), vacant = (row: KongRow | KongDraft) => "state" in row && kongVacant(row), key = (ids: readonly string[]) => [...ids].sort().join("|");
  // A rejected piece frees its slot and is not offered again. One held because something changed can be made again, corrected.
  const blocks = (row: KongRow | KongDraft) => !("state" in row) || row.state === "rejected" || !vacant(row);
  for (let index = 0; index < 7; index++) {
    const day = kongAddDays(weekOf, index), number = Math.round(Date.parse(`${day}T12:00:00Z`) / DAY), timeArm: KongVariant = testing === "time" ? number % 2 ? "b" : "a" : defaults.time;
    for (const { lane, networks, kind } of FAMILIES) {
      // One thing at a time: the hours and the texts are only tried where it is already known which kind of video goes best.
      const settled = lane === "v" && networks.every(network => input.leads[network]);
      (lane === "p" ? PHOTO_TIMES : KONG_TIMES[settled ? timeArm : defaults.time]).forEach((hour, position) => {
      const slot = kongTime(day, hour), name = `${lane}${position}`, today = taken.filter(row => row.day === day && family(row, lane) && !vacant(row));
      if (slot < now + LEAD_MS || today.length >= KONG_DAILY_MAX || today.some(row => row.lane === name)) return;
      const ahead = (event: KongEvent) => Date.parse(event.startsAt) - slot, near = usable.filter(event => ahead(event) > HOUR && ahead(event) <= AHEAD_DAYS * DAY);
      const mine = taken.filter(row => family(row, lane) && blocks(row)), alone = mine.filter(row => row.eventIds.length === 1), others = taken.filter(row => row.day === day && !vacant(row) && (lane === "v" ? family(row, "p") : lane === "p" && family(row, "v")));
      // Near nights first, so that the weekend is not spent on Monday; then the owner's order of clubs; a guestlist weighs, and the same club twice in a day does not help.
      const score = (event: KongEvent) => Math.floor(ahead(event) / DAY) * 6 + kongClub(event.venue).rank + (event.guestlistFor ? 0 : 4) + (today.some(row => row.venue === event.venue) ? 8 : 0) + (others.some(row => row.eventIds.includes(event.id)) ? 10 : 0), order = (a: KongEvent, b: KongEvent) => score(a) - score(b) || a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id);
      // A night that already had its piece gets another one only if its guestlist opened (or is for others) since then: that is news.
      const single = near.filter(event => !alone.some(row => row.eventIds[0] === event.id && (!event.guestlistFor || row.guestlistFor === event.guestlistFor))).sort(order)[0]; let events = single ? [single] : null;
      // No new night left: one round-up a day, of nights in one club with the same kind of guestlist, and never the same one twice.
      if (!events && lane !== "p" && !today.some(row => row.eventIds.length > 1)) {
        const groups = new Map<string, KongEvent[]>(); for (const event of near.filter(item => kongClub(item.venue).rank < 20).sort(order)) { const name = `${event.venue}|${event.guestlistFor}`; groups.set(name, [...groups.get(name) ?? [], event]); }
        for (const all of groups.values()) { const group = all.slice(0, ROUNDUP_MAX); if (group.length > 1 && !mine.some(row => key(row.eventIds) === key(group.map(event => event.id)))) { events = group.sort((a, b) => a.startsAt.localeCompare(b.startsAt)); break; } } }
      if (!events) return;
      const turn = number * 3 + position, clipOf = (event: KongEvent) => input.clips.find(item => kongClub(item.venue).tag === kongClub(event.venue).tag && !mine.some(row => row.clipId === item.id)), inCharge = kongInCharge(networks, turn), lead = input.leads[inCharge] ?? null;
      // Which kind of video. A still photo is made to carry a song: on YouTube and Facebook it only goes with the owner's file.
      let format: KongFormat = "photo", list: KongEvent[] | null = null;
      if (lane !== "p") { const nights = index >= 2 && index <= 4 && !today.some(row => row.eventIds.length > 1) ? weekendList(near, weekOf, ids => mine.some(row => key(row.eventIds) === key(ids))) : null, clip = clipOf(events[0]);
        const able: KongFormat[] = events.length > 1 ? [clip ? "club" : "list"] : ["animated", ...(lane !== "v" || kongSongFor({ events }, input.songs) ? ["still" as const] : []), "short", "hook", ...(clip ? ["club" as const] : []), ...(nights ? ["list" as const] : [])];
        format = chooseKongFormat({ at: slot, weekOf, hour: position, club: kongClub(events[0].venue).tag, weekend: isWeekend(day) }, able, [...input.history, ...taken].filter(row => family(row, lane) && !vacant(row)).map(kongUse), turn, lead, input.led[inCharge] ?? []);
        if (format === "list" && events.length === 1) list = nights; }
      if (list) events = list; const weekend = format === "list" && kongWeekend(events, weekOf);
      // Turn by turn: each arm meets every hour and every one of the four layouts.
      const arm: KongVariant = testing === "time" ? timeArm : (turn + Math.floor(turn / 8)) % 2 ? "b" : "a", tested = settled && events.length === 1 && format === lead && !kongExplores(turn), guestlistFor = events[0].guestlistFor;
      const { caption, hashtags } = kongCaption(events, guestlistFor, tested && testing === "caption" ? arm : defaults.caption, weekend), youtubeTitle = lane === "v" ? kongYoutubeTitle(events, weekend) : null; if (kongCaptionProblems(caption, hashtags, kongFacts(events, guestlistFor)).length || (youtubeTitle !== null && kongYoutubeTitleProblems(youtubeTitle, kongFacts(events, guestlistFor)).length)) return;
      // A real video of that club, once in each lane.
      const clip = format === "club" ? clipOf(events[0]) : undefined;
      const draft: KongDraft = { weekOf, day, lane: name, slotAt: new Date(slot).toISOString(), networks: [...networks], kind: clip ? "real_video" : kind, format, eventIds: events.map(event => event.id), venue: [...new Set(events.map(event => event.venue))].join(", "), guestlistFor, caption, hashtags, events, clipId: clip?.id ?? null,
        look: turn + Math.floor(turn / 4), youtubeTitle, ...(tested ? { experiment: { variable: testing, variant: arm } } : lane !== "p" && format !== lead ? { experiment: { variable: "format" as const, variant: format } } : {}) };
      taken.push(draft); out.push(draft);
      });
    }
  }
  return out;
}
/** This week, and from Friday also the next one. */
export const kongWeeks = (now: number) => { const monday = kongMonday(kongDay(now)), friday = kongTime(kongAddDays(monday, 4), "00:00"); return now >= friday ? [monday, kongAddDays(monday, 7)] : [monday]; };

/** Why a piece is no longer true, or null. Only for a whole reading of KONG: an event that is not there is not there. */
export function kongChanged(row: Pick<KongRow, "events" | "guestlistFor">, agenda: readonly KongEvent[]): string | null {
  const file = (url: string | null) => url && url.split("?")[0] + (/[?&]url=([^&]+)/.exec(url)?.[1] ?? "");
  for (const was of row.events) {
    const is = agenda.find(event => event.id === was.id) ?? agenda.find(event => event.venue === was.venue && event.startsAt === was.startsAt && event.title.toLowerCase() === was.title.toLowerCase());
    if (!is) return `KONG ya no muestra «${was.title}».`; if (was.hourKnown && !is.hourKnown) return `KONG ya no confirma la hora de «${was.title}».`; if (is.startsAt !== was.startsAt) return `KONG cambió la fecha o la hora de «${was.title}».`; if (is.venue !== was.venue || is.title !== was.title) return `KONG cambió el nombre o el local de «${was.title}».`;
    if (row.guestlistFor && is.guestlistFor !== row.guestlistFor) return `La guestlist de «${was.title}» cambió en KONG.`; if (is.soldOut && !is.guestlistFor) return `«${was.title}» está agotado.`; if (file(is.flyerUrl) !== file(was.flyerUrl)) return `KONG cambió el flyer de «${was.title}».`;
  }
  return null;
}

// ---- One change at a time ----
export const KONG_VARIABLES: KongVariable[] = ["caption", "time"];
/** `variable`: the text or the hour, or "format:" and the network, with the kind of video that leads there ("none" = nobody any more). */
export type KongDecision = { variable: string; winner: string; decidedAt: string };
const arms = (decisions: readonly KongDecision[]) => decisions.filter((row): row is KongDecision & { variable: "caption" | "time"; winner: KongVariant } => (row.variable === "caption" || row.variable === "time") && (row.winner === "a" || row.winner === "b"));
/** Who leads now in each network, and every one that led some time. */
export function kongLeads(decisions: readonly KongDecision[]): { leads: KongLeads; led: Partial<Record<KongNetwork, KongFormat[]>> } { const leads: KongLeads = {}, led: Partial<Record<KongNetwork, KongFormat[]>> = {}; for (const network of KONG_SOCIAL_NETWORKS) for (const row of decisions.filter(item => item.variable === `format:${network}`)) if (row.winner === "none") delete leads[network]; else { leads[network] = row.winner as KongFormat; led[network] = [...new Set([...led[network] ?? [], leads[network]!])]; } return { leads, led }; }
export const kongTesting = (decisions: readonly KongDecision[]) => KONG_VARIABLES[arms(decisions).length % KONG_VARIABLES.length];
export const kongDefaults = (decisions: readonly KongDecision[]): KongDefaults => { const out: KongDefaults = { caption: "a", time: "a" }; for (const row of arms(decisions)) out[row.variable] = row.winner; return out; };
const median = kongMedian;
/** Each piece is compared with what is normal on that same network. Without enough pieces in both arms, or without a clear gain, nothing changes. */
export function judgeKongTest(items: readonly { variant: string; at24h: KongMetrics | undefined }[], current: KongVariant): { winner: KongVariant; lift: number; samples: { a: number; b: number } } | null {
  const rows = items.flatMap(item => Object.entries(item.at24h ?? {}).flatMap(([network, metrics]) => typeof metrics?.views === "number" ? [{ variant: item.variant, network, views: metrics.views }] : [])), normal = new Map([...new Set(rows.map(row => row.network))].map(network => [network, median(rows.filter(row => row.network === network).map(row => row.views))]));
  const pieces = (variant: KongVariant) => items.filter(item => item.variant === variant && Object.values(item.at24h ?? {}).some(metrics => typeof metrics?.views === "number")).length, samples = { a: pieces("a"), b: pieces("b") }; if (Math.min(samples.a, samples.b) < KONG_MIN_SAMPLES) return null;
  const arm = (variant: KongVariant) => { const ratios = rows.filter(row => row.variant === variant && normal.get(row.network)! > 0).map(row => row.views / normal.get(row.network)!); return ratios.length ? median(ratios) : 0; };
  const other: KongVariant = current === "a" ? "b" : "a", lift = arm(current) > 0 ? arm(other) / arm(current) : 1; return { winner: lift >= KONG_MIN_LIFT ? other : current, lift, samples };
}
