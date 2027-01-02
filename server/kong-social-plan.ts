// The week of "Redes KONG": which event goes in which slot, with no AI and no chance. It only fills what is empty, so it can
// run again every day: new events come in, and what is already there is not touched.
import { createHash } from "node:crypto";
import { chooseKongFormat, chooseKongSound, kongExplores, kongInCharge, kongMedian, KONG_MIN_LIFT, KONG_MIN_SAMPLES, type KongLeads, type KongUse } from "./kong-social-formats";
import { kongAddDays, kongCaption, kongCaptionProblems, kongClub, kongDay, kongFacts, kongFormatOf, kongTooEarly, KONG_SOCIAL_NETWORKS, kongMonday, kongTime, kongWeekend, kongYoutubeTitle, kongYoutubeTitleProblems, KONG_WEEK_DESIGN, KONG_WEEK_DESIGNS, type KongWeekDesign, type KongEvent, type KongFormat, type KongListKind, type KongMetrics, type KongNetwork, type KongSocialItem, type KongSocialKind, type KongSongName, type KongVariable, type KongVariant } from "@shared/kong-social";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** `lane`: v = video for YouTube and Facebook; i = the one for Instagram, apart because its music may be put by hand; t = TikTok's own file; p = flyer photo, only on Facebook. */
export type KongRow = Omit<KongSocialItem, "hash"> & { day: string; lane: string; revision: number; events: KongEvent[]; /** Which layout the picture takes. */ look: number; clipId: string | null; /** Its file carries the DJ's song, from a file of the owner. */ withSong: boolean; byHand: "pending" | "scheduled" | null; /** A post that he made himself: where it is, and when it came out if the network says it. */ posted?: { url: string; ref: string | null; at: string | null } | null;
  /** How many times its file could not be made, and how many of them it was the machine and not the piece. */ tries?: number; machineTries?: number;
  /** He changed it, or asked for another kind: from then on it only goes out with his own yes. */ touched?: boolean; approvedBy?: "owner" | "standing"; /** The last order about "Publicar solo" when it got its yes. */ yesSeq?: number; /** Its file is being made, until then at most. */ renderUntil?: string | null };
export type KongDraft = Omit<KongRow, "id" | "revision" | "media" | "media4k" | "withSong" | "instagram" | "tiktok" | "song" | "state" | "byHand" | "tries" | "machineTries" | "posted" | "touched" | "approvedBy" | "yesSeq" | "renderUntil">;
/** Two names joined by "&" are kept as one act: a song may be known by either of them. */
const isDj = (artist: string, dj: string) => [artist, ...artist.split(/\s+(?:&|and|x)\s+/i)].some(name => kongPlain(name) === kongPlain(dj));
/** The owner's own file of a song, for the nights of that DJ. */
export type KongSong = { id: string; dj: string; startSeconds: number };
/** Without accents, capitals or signs. */
export const kongPlain = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const kongSongFor = (row: Pick<KongRow, "events">, songs: readonly KongSong[]) => { for (const name of row.events.flatMap(event => event.artists)) { const song = songs.find(item => isDj(name, item.dj)); if (song) return song; } return null; };
/** The most played song of the first who plays and whose song is known. */
export const kongSongName = (row: Pick<KongRow, "events">, names: readonly KongSongName[]) => { for (const artist of row.events.flatMap(event => event.artists)) { const name = names.find(item => isDj(artist, item.dj)); if (name) return name; } return null; };
/** TikTok always, and Instagram when the DJ's song is added inside the app, so he posts it there. The half that goes without a song goes by itself. */
export const kongByHand = (row: Pick<KongRow, "networks" | "withSong" | "sound">) => row.networks.includes("tiktok") || (row.networks.includes("instagram") && !row.withSong && row.sound !== "none");
export type KongClip = { id: string; venue: string; mediaId: string; createdAt: string; /** A night in Miami that belongs to no event: only for the agenda of a week, and never for one party. `venue` says where it was filmed, for him alone. */ general?: boolean };
/** A video that already went out, or is on its way, and in which lane. */
export type KongWorn = { clipId: string; lane: string; at: number; design?: KongWeekDesign | null };
export type KongDefaults = { caption: KongVariant; time: KongVariant };
export const KONG_TIMES: Record<KongVariant, string[]> = { a: ["12:00", "17:00", "20:30"], b: ["13:30", "18:30", "21:45"] };
export const PHOTO_TIMES = ["10:30", "15:30"], AHEAD_DAYS = 7, ROUNDUP_MAX = 4; const LEAD_MS = HOUR;
export const KONG_FAMILIES: { lane: "v" | "i" | "t" | "p"; networks: KongNetwork[]; kind: KongSocialKind }[] = [{ lane: "v", networks: ["facebook", "youtube"], kind: "flyer_video" }, { lane: "i", networks: ["instagram"], kind: "flyer_video" }, { lane: "t", networks: ["tiktok"], kind: "flyer_video" }, { lane: "p", networks: ["facebook"], kind: "flyer_photo" }];
/** What does not count for its slot any more. */
export const kongVacant = (row: Pick<KongRow, "state" | "byHand">) => row.state === "rejected" || (row.state === "held" && !row.byHand);
export const KONG_DAILY_MAX = 3;

/** What the owner sees, and nothing else: change any of it and his yes is gone. */
export const kongHash = (row: Pick<KongSocialItem, "caption" | "hashtags" | "youtubeTitle" | "media" | "media4k" | "song" | "networks" | "slotAt">) => createHash("sha256").update(JSON.stringify([row.caption, row.hashtags, row.youtubeTitle, row.media?.sha256 ?? null, row.media4k?.sha256 ?? null, row.song ? [row.song.dj, row.song.title, row.song.searchText] : null, [...row.networks].sort(), new Date(row.slotAt).toISOString()])).digest("hex");
/** The most that a piece may be late. The office's clock comes every quarter of an hour. */
export const KONG_LATE_MS = 55 * 60_000;
/** After this it is no longer worth sending: the night began, or its hour passed. */
export const kongUntil = (row: Pick<KongRow, "slotAt" | "events">) => Math.min(Date.parse(row.slotAt) + KONG_LATE_MS, ...row.events.map(event => Date.parse(event.startsAt)));
/** Nights of KONG (by their number there) that the owner already posted himself on every network, outside of this team: they are not posted again. Charlotte de Witte at Factory Town, 2 January 2027. */
export const KONG_TOLD_BY_HAND: ReadonlySet<string> = new Set(["fa39aebb-0b1a-4564-b67e-da751ca853b0"]);
const isNight = (a: Pick<KongEvent, "venue" | "startsAt" | "title">, b: Pick<KongEvent, "venue" | "startsAt" | "title">) => a.startsAt === b.startsAt && a.venue.toLowerCase() === b.venue.toLowerCase() && a.title.toLowerCase() === b.title.toLowerCase();
/** The night of a piece in KONG's agenda, under any of the numbers that KONG gives it. */
export const kongNightIn = (agenda: readonly KongEvent[], was: KongEvent) => agenda.find(event => event.id === was.id) ?? agenda.find(event => event.sameIds?.includes(was.id)) ?? agenda.find(event => isNight(event, was));
/** The pieces with the number that each of their nights has now, to compare them. Only for planning: a piece that is not made again keeps its own. */
export const kongSameNights = <T extends Pick<KongRow, "events" | "eventIds">>(rows: readonly T[], agenda: readonly KongEvent[]): T[] => rows.map(row => { const ids = row.events.map(event => kongNightIn(agenda, event)?.id ?? event.id); return ids.join() === row.eventIds.join() ? row : { ...row, eventIds: ids, events: row.events.map((event, i) => ({ ...event, id: ids[i] })) }; });
export const kongToldByHand = (event: Pick<KongEvent, "id" | "sameIds">) => [event.id, ...event.sameIds ?? []].some(id => KONG_TOLD_BY_HAND.has(id));
/** A flyer post needs a real flyer and somebody who plays. Sold out with no guestlist: there is nothing to go to. */
export const kongPostable = (event: KongEvent) => !kongToldByHand(event) && !!event.flyerUrl && event.artists.length > 0 && !(event.soldOut && !event.guestlistFor);

/** Which of the three hours of the day it has. One that he moved is counted in the nearest. */
const hourOf = (row: Pick<KongRow, "slotAt" | "day">) => { const at = Date.parse(row.slotAt), far = KONG_TIMES.a.map(hour => Math.abs(at - kongTime(row.day, hour))); return far.indexOf(Math.min(...far)); };
export const isWeekend = (day: string) => [0, 5, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());
export const kongUse = (row: Pick<KongRow, "kind" | "format" | "slotAt" | "day" | "weekOf" | "events" | "sound">): KongUse => ({ format: kongFormatOf(row), ...(row.sound ? { sound: row.sound } : {}), at: Date.parse(row.slotAt), weekOf: row.weekOf, hour: hourOf(row), club: kongClub(row.events[0].venue).tag, weekend: isWeekend(row.day) });
/** What a list says of itself. */
export const kongListKind = (row: Pick<KongRow, "kind" | "format" | "events" | "weekOf" | "news">): KongListKind => kongFormatOf(row) === "week" ? "week" : kongFormatOf(row) !== "list" ? false : row.news ? "open" : kongWeekend(row.events, row.weekOf) && "weekend";
/** The lower, the sooner it goes: near nights first, so that the weekend is not spent on Monday; an open guestlist before any night of the next days without one; then the owner's order of clubs. */
export const kongScore = (event: KongEvent, slot: number) => Math.floor((Date.parse(event.startsAt) - slot) / DAY) * 6 + kongClub(event.venue).rank + (event.guestlistFor ? 0 : 24);
/** The words, the club and the nights of a piece. Null: they break a rule, so there is no piece. */
export function kongWords(events: readonly KongEvent[], guestlistFor: KongEvent["guestlistFor"], youtube: boolean, variant: KongVariant, list: KongListKind): Pick<KongDraft, "events" | "eventIds" | "venue" | "guestlistFor" | "caption" | "hashtags" | "youtubeTitle"> | null {
  const { caption, hashtags } = kongCaption(events, guestlistFor, variant, list), youtubeTitle = youtube ? kongYoutubeTitle(events, list) : null, facts = kongFacts(events, guestlistFor, list === "week"); if (kongCaptionProblems(caption, hashtags, facts).length || (youtubeTitle !== null && kongYoutubeTitleProblems(youtubeTitle, facts).length)) return null;
  return { events: [...events], eventIds: events.map(event => event.id), venue: [...new Set(events.map(event => event.venue))].join(", "), guestlistFor, caption, hashtags, youtubeTitle };
}
// ---- The agenda of a week over one of his general videos ----
export const KONG_WEEK_MIN = 3, KONG_WEEK_MAX = 5;
export const isKongWeek = (row: Pick<KongRow | KongDraft, "kind" | "format">) => kongFormatOf(row) === "week";
/** Facebook's extra place counts as the lane of Facebook's videos. */
const weekLane = (lane: string) => lane[0] === "x" ? "v" : lane[0];
/** One a day in each network, and after one that he said no to there is no other that day. */
export const kongWeekTold = (rows: readonly (KongRow | KongDraft)[], day: string, networks: readonly KongNetwork[]) => rows.some(row => row.day === day && isKongWeek(row) && row.networks.some(network => networks.includes(network)) && (!("state" in row) || row.state === "rejected" || !kongVacant(row)));
/** The agendas of a week in any of those networks: never more than three, also when this kind wins. */
export const KONG_WEEK_TARGET = 3;
export const kongWeekCount = (rows: readonly (KongRow | KongDraft)[], weekOf: string, networks: readonly KongNetwork[]) => Math.max(...networks.map(network => rows.filter(row => row.weekOf === weekOf && isKongWeek(row) && row.networks.includes(network) && (!("state" in row) || !kongVacant(row))).length));
/** Photos and videos together: whether that day of Facebook already has its five. */
export const kongFacebookFull = (rows: readonly (KongRow | KongDraft)[], day: string) => rows.filter(row => row.day === day && row.networks.includes("facebook") && (!("state" in row) || !kongVacant(row))).length >= dailyMax("facebook");
/** The general video of a place: none comes back in a lane until all of them went out there. The lanes start apart, so that the same one is not everywhere on one day. */
export function kongGeneralClip(clips: readonly KongClip[], lane: string, rows: readonly (KongRow | KongDraft)[], worn: readonly KongWorn[] = []): KongClip | null {
  const all = clips.filter(clip => clip.general), mine = weekLane(lane), uses = [...worn.filter(use => weekLane(use.lane) === mine), ...rows.flatMap(row => row.clipId && weekLane(row.lane) === mine && (!("state" in row) || !kongVacant(row)) ? [{ clipId: row.clipId, at: Date.parse(row.slotAt) }] : [])], start = { v: 0, i: 3, t: 6 }[mine] ?? 0;
  const of = (clip: KongClip) => uses.filter(use => use.clipId === clip.id), last = (clip: KongClip) => Math.max(0, ...of(clip).map(use => use.at)), turn = new Map(all.map((clip, i) => [clip.id, (i - start % all.length + all.length) % all.length]));
  return [...all].sort((a, b) => of(a).length - of(b).length || last(a) - last(b) || turn.get(a.id)! - turn.get(b.id)!)[0] ?? null;
}
/** The look of the next one: with that video it is one that this lane has not seen, and among those the one that went out least, here and in all the networks. */
export function kongWeekDesign(clipId: string, lane: string, rows: readonly (KongRow | KongDraft)[], worn: readonly KongWorn[] = []): KongWeekDesign {
  const uses = [...worn, ...rows.flatMap(row => row.clipId && isKongWeek(row) && (!("state" in row) || !kongVacant(row)) ? [{ clipId: row.clipId, lane: row.lane, design: row.design }] : [])].filter(use => use.design !== null).map(use => ({ ...use, lane: weekLane(use.lane), design: use.design ?? "list" })), mine = uses.filter(use => use.lane === weekLane(lane)), start = { v: 0, i: 2, t: 4 }[weekLane(lane)] ?? 0, many = KONG_WEEK_DESIGNS.length;
  const cost = (design: KongWeekDesign) => [mine.filter(use => use.design === design && use.clipId === clipId).length, mine.filter(use => use.design === design).length, uses.filter(use => use.design === design).length, (KONG_WEEK_DESIGNS.indexOf(design) - start + many) % many];
  return [...KONG_WEEK_DESIGNS].sort((a, b) => { const x = cost(a), y = cost(b), i = x.findIndex((value, k) => value !== y[k]); return i < 0 ? 0 : x[i] - y[i]; })[0];
}
/** Video, look and nights of a new agenda. Null = there is no general video, or there are not enough nights. */
export function kongWeekPick(input: { clips: readonly KongClip[]; agenda: readonly KongEvent[]; worn?: readonly KongWorn[] }, slot: number, lane: string, rows: readonly (KongRow | KongDraft)[]): { clip: KongClip; design: KongWeekDesign; events: KongEvent[] } | null {
  const clip = kongGeneralClip(input.clips, lane, rows, input.worn); if (!clip) return null; const design = kongWeekDesign(clip.id, lane, rows, input.worn), events = kongWeekNights(input.agenda, slot, lane, rows, KONG_WEEK_DESIGN[design].nights); return events && { clip, design, events };
}
/** Three to five real nights in Miami between that hour and the Sunday, each in another club and, when it can be, not more than two of the same day: first the ones that this lane told least, then by the same order as always. Null = there are not enough, or it would be the same ones again. */
export function kongWeekNights(agenda: readonly KongEvent[], slot: number, lane: string, rows: readonly (KongRow | KongDraft)[], most = KONG_WEEK_MAX): KongEvent[] | null {
  const day = kongDay(slot), sunday = kongAddDays(kongMonday(day), 6), mine = rows.filter(row => weekLane(row.lane) === weekLane(lane)), before = mine.filter(isKongWeek), key = (ids: readonly string[]) => [...ids].sort().join("|"), had = new Set(before.map(row => key(row.eventIds)));
  const no = new Set(mine.filter(row => "state" in row && row.state === "rejected" && row.eventIds.length === 1).map(row => row.eventIds[0])), told = (event: KongEvent) => before.filter(row => row.eventIds.includes(event.id)).length, score = new Map(agenda.map(event => [event.id, told(event) * 12 + kongClub(event.venue).rank + (event.guestlistFor ? 0 : 6)]));
  const pool = agenda.filter(event => kongPostable(event) && /^miami(?: beach)?$/i.test(event.city ?? "") && Date.parse(event.startsAt) > slot + HOUR && kongDay(event.startsAt) <= sunday && !no.has(event.id)).sort((a, b) => score.get(a.id)! - score.get(b.id)! || a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
  const venues = new Set<string>(), nights = pool.filter(event => { const club = kongClub(event.venue).tag; return !venues.has(club) && !!venues.add(club); }), perDay = new Map<string, number>(), later: KongEvent[] = [], first = nights.filter(event => { const date = kongDay(event.startsAt), had = perDay.get(date) ?? 0; perDay.set(date, had + 1); if (had >= 2) later.push(event); return had < 2; }), order = [...first, ...later];
  for (let size = Math.min(most, order.length); size >= KONG_WEEK_MIN; size--) { const events = order.slice(0, size); if (!had.has(key(events.map(event => event.id)))) return events.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id)); }
  return null;
}
/** One night of the Friday, one of the Saturday and one of the Sunday of that week, with the same kind of guestlist and, when there are, in three clubs. */
function weekendList(near: readonly KongEvent[], weekOf: string, had: (ids: string[]) => boolean): KongEvent[] | null {
  const night = (event: KongEvent) => kongDay(event.startsAt); let best: { events: KongEvent[]; cost: number } | null = null;
  for (const who of ["ladies", "everyone", null, "men"] as const) { const [fri, sat, sun] = [4, 5, 6].map(add => near.filter(event => event.guestlistFor === who && night(event) === kongAddDays(weekOf, add) && kongClub(event.venue).rank < 20).sort((a, b) => kongClub(a.venue).rank - kongClub(b.venue).rank || a.id.localeCompare(b.id)).slice(0, 8));
    for (const a of fri) for (const b of sat) for (const c of sun) { const events = [a, b, c], cost = (3 - new Set(events.map(event => kongClub(event.venue).tag)).size) * 40 + (who ? 0 : 12) + events.reduce((sum, event) => sum + kongClub(event.venue).rank, 0); if ((!best || cost < best.cost) && !had(events.map(event => event.id))) best = { events, cost }; } }
  return best?.events ?? null;
}
export type KongPlanInput = { now: number; weekOf: string; agenda: readonly KongEvent[]; /** Also the weeks beside it: nothing is repeated across a Monday. */ rows: readonly KongRow[]; clips: readonly KongClip[]; defaults: KongDefaults; testing: KongVariable; /** Who won in each network, who only seems better, and who won some time. */ leads: KongLeads; hints?: KongLeads; led: Partial<Record<KongNetwork, KongFormat[]>>; /** What went out in the weeks before `rows`. */ history: readonly KongRow[]; songs: readonly KongSong[]; /** The videos that went out before `rows`. */ worn?: readonly KongWorn[] };
export function planKongWeek(given: KongPlanInput): KongDraft[] {
  const input = { ...given, rows: kongSameNights(given.rows, given.agenda) };
  const { now, weekOf, defaults, testing } = input, usable = input.agenda.filter(kongPostable), taken: (KongRow | KongDraft)[] = [...input.rows], out: KongDraft[] = [];
  const family = (row: KongRow | KongDraft, lane: string) => row.lane.startsWith(lane), vacant = (row: KongRow | KongDraft) => "state" in row && kongVacant(row), key = (ids: readonly string[]) => [...ids].sort().join("|");
  // A rejected piece frees its slot and is not offered again. One held because something changed can be made again, corrected.
  const blocks = (row: KongRow | KongDraft) => !("state" in row) || row.state === "rejected" || !vacant(row);
  for (let index = 0; index < 7; index++) {
    const day = kongAddDays(weekOf, index), number = Math.round(Date.parse(`${day}T12:00:00Z`) / DAY), timeArm: KongVariant = testing === "time" ? number % 2 ? "b" : "a" : defaults.time;
    for (const { lane, networks, kind } of KONG_FAMILIES) {
      // One thing at a time: the hours and the texts are only tried where it is already known which kind of video goes best.
      const settled = lane === "v" && networks.every(network => input.leads[network]);
      (lane === "p" ? PHOTO_TIMES : KONG_TIMES[settled ? timeArm : defaults.time]).forEach((hour, position) => {
      const slot = kongTime(day, hour), name = `${lane}${position}`, today = taken.filter(row => row.day === day && family(row, lane) && !vacant(row));
      if (slot < now + LEAD_MS || kongTooEarly({ networks, slotAt: new Date(slot).toISOString() }) || today.length >= KONG_DAILY_MAX || today.some(row => row.lane === name) || (lane === "p" && kongFacebookFull(taken, day))) return;
      const ahead = (event: KongEvent) => Date.parse(event.startsAt) - slot, near = usable.filter(event => ahead(event) > HOUR && ahead(event) <= AHEAD_DAYS * DAY);
      // A night that he said no to does not come back inside a list, and after a list that he said no to there is no other one that day.
      const no = new Set(taken.filter(row => family(row, lane) && "state" in row && row.state === "rejected" && row.eventIds.length === 1).map(row => row.eventIds[0])), listed = taken.some(row => row.day === day && family(row, lane) && row.eventIds.length > 1 && !isKongWeek(row) && blocks(row));
      const mine = taken.filter(row => family(row, lane) && blocks(row)), alone = mine.filter(row => row.eventIds.length === 1), others = taken.filter(row => row.day === day && !vacant(row) && !isKongWeek(row) && (lane === "v" ? family(row, "p") : lane === "p" && family(row, "v")));
      // The same club twice in a day does not help.
      const score = (event: KongEvent) => kongScore(event, slot) + (today.some(row => row.venue === event.venue) ? 8 : 0) + (others.some(row => row.eventIds.includes(event.id)) ? 10 : 0), order = (a: KongEvent, b: KongEvent) => score(a) - score(b) || a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id);
      // A night that already had its piece gets another one only if its guestlist opened (or is for others) since then: that is news.
      const single = near.filter(event => !alone.some(row => row.eventIds[0] === event.id && (!event.guestlistFor || row.guestlistFor === event.guestlistFor || (!!row.guestlistFor && !!event.alsoFor?.includes(row.guestlistFor))))).sort(order)[0]; let events = single ? [single] : null;
      // No new night left: one round-up a day, of nights in one club with the same kind of guestlist, and never the same one twice.
      if (!events && lane !== "p" && !listed) {
        const groups = new Map<string, KongEvent[]>(); for (const event of near.filter(item => kongClub(item.venue).rank < 20 && !no.has(item.id)).sort(order)) { const name = `${event.venue}|${event.guestlistFor}`; groups.set(name, [...groups.get(name) ?? [], event]); }
        for (const all of groups.values()) { const group = all.slice(0, ROUNDUP_MAX); if (group.length > 1 && !mine.some(row => key(row.eventIds) === key(group.map(event => event.id)))) { events = group.sort((a, b) => a.startsAt.localeCompare(b.startsAt)); break; } } }
      // Over one of his general videos, once a day in each network.
      const pick = lane === "p" || kongWeekTold(taken, day, networks) || kongWeekCount(taken, weekOf, networks) >= KONG_WEEK_TARGET ? null : kongWeekPick(input, slot, lane, taken), week = pick?.events ?? null; if (!events && week) events = week;
      if (!events) return;
      const turn = number * 3 + position, clipOf = (event: KongEvent) => input.clips.find(item => !item.general && kongClub(item.venue).tag === kongClub(event.venue).tag && !mine.some(row => row.clipId === item.id)), inCharge = kongInCharge(networks, turn), lead = input.leads[inCharge] ?? null, hint = input.hints?.[inCharge] ?? null;
      // Which kind of video. A still photo is made to carry a song: on YouTube and Facebook it only goes with the owner's file.
      const uses = [...input.history, ...taken].filter(row => family(row, lane) && !vacant(row)).map(kongUse), here = { at: slot, weekOf, hour: position, club: kongClub(events[0].venue).tag, weekend: isWeekend(day) }, sound = lane === "i" ? chooseKongSound(here, uses, turn) : undefined;
      let format: KongFormat = "photo", list: KongEvent[] | null = null;
      if (lane !== "p") { const nights = index >= 2 && index <= 4 && !listed ? weekendList(near.filter(event => !no.has(event.id)), weekOf, ids => mine.some(row => key(row.eventIds) === key(ids))) : null, clip = clipOf(events[0]);
        const able: KongFormat[] = events === week ? [] : events.length > 1 ? [clip ? "club" : "list"] : ["animated", ...(sound === "none" ? [] : lane !== "v" || kongSongFor({ events }, input.songs) ? ["still" as const] : []), "short", "hook", ...(clip ? ["club" as const] : []), ...(nights ? ["list" as const] : [])]; if (week) able.push("week");
        format = chooseKongFormat(here, able, uses.filter(use => !sound || use.sound === sound || use.format === "week"), turn, lead ?? hint, input.led[inCharge] ?? [], !!lead);
        if (format === "list" && events.length === 1) list = nights; if (format === "week") list = week; }
      if (list) events = list; const weekend: KongListKind = format === "week" ? "week" : format === "list" && kongWeekend(events, weekOf) && "weekend";
      // Turn by turn: each arm meets every hour and every one of the four layouts.
      const arm: KongVariant = testing === "time" ? timeArm : (turn + Math.floor(turn / 8)) % 2 ? "b" : "a", tested = settled && events.length === 1 && format === lead && !kongExplores(turn), guestlistFor = format === "week" ? null : events[0].guestlistFor;
      const wanted = tested && testing === "caption" ? arm : defaults.caption, piece = { lane: name, events, eventIds: events.map(event => event.id), guestlistFor, caption: "" }, same = lane === "v" && events.length === 1 && taken.some(row => row.lane.startsWith("p") && row.eventIds.join() === piece.eventIds.join() && row.caption === kongCaption(events, guestlistFor, wanted).caption);
      const variant: KongVariant = lane === "p" ? kongOtherText(piece, taken, defaults.caption) : same ? wanted === "a" ? "b" : "a" : wanted, words = kongWords(events, guestlistFor, lane === "v", variant, weekend); if (!words) return;
      // A real video of that club, once in each lane.
      const clip = format === "week" ? pick!.clip : format === "club" ? clipOf(events[0]) : undefined;
      const draft: KongDraft = { weekOf, day, lane: name, slotAt: new Date(slot).toISOString(), networks: [...networks], kind: clip ? "real_video" : kind, format, ...words, .../* it brings its own music, so nobody has to add one: it goes by itself */ (sound ? { sound: format === "week" ? "none" as const : sound } : {}), ...(format === "week" ? { design: pick!.design } : {}), clipId: clip?.id ?? null,
        look: turn + Math.floor(turn / 4), ...(tested && !(testing === "caption" && variant !== arm) ? { experiment: { variable: testing, variant: arm } } : lane !== "p" && format !== lead ? { experiment: { variable: "format" as const, variant: format } } : {}) };
      taken.push(draft); out.push(draft);
      });
    }
  }
  return out;
}
// ---- "Publicar solo" ----
/** What the owner last said. `off`: the last order that ended it (also "Parar todo"); `stop`: the last "Parar todo". */
export type KongAutoState = { on: boolean; at: string | null; seq: number; off: number; stop: number };
/** A standing yes is worth while it goes on without a break. His own tap is worth until he stops everything. */
export const kongYesHolds = (row: Pick<KongRow, "approvedBy" | "yesSeq">, auto: KongAutoState) => row.approvedBy === "standing" ? auto.on && auto.off <= (row.yesSeq ?? 0) : auto.stop <= (row.yesSeq ?? 0);
/** He has at least this long to see it on the screen and say no. */
export const KONG_NOTICE_MS = 2 * HOUR;
/** Three videos a day in each network. Facebook has its photos too: five in all, and its extra agenda of the week is one of them. */
const dailyMax = (network: KongNetwork) => network === "facebook" ? KONG_DAILY_MAX + PHOTO_TIMES.length : KONG_DAILY_MAX;
/** Word for word what the team writes for those nights. */
export function kongFromTemplate(row: Pick<KongRow, "events" | "guestlistFor" | "caption" | "hashtags" | "youtubeTitle" | "kind" | "format" | "weekOf" | "networks" | "news">): boolean { return kongTemplateOf(row) !== null; }
/** With which of the two texts it was written, and whether with the titles as KONG writes them (the first pieces). Null = those words are not the team's. */
export function kongTemplateOf(row: Parameters<typeof kongFromTemplate>[0]): { variant: KongVariant; raw: boolean } | null {
  const list = kongListKind(row); if (!row.events.length || (list === "week" ? row.guestlistFor !== null : row.events.some(event => event.guestlistFor !== row.guestlistFor))) return null;
  for (const raw of [false, true]) for (const variant of ["a", "b"] as const) { const made = kongCaption(row.events, row.guestlistFor, variant, list, raw); if (made.caption === row.caption && made.hashtags.join() === row.hashtags.join() && (!row.networks.includes("youtube") || row.youtubeTitle === kongYoutubeTitle(row.events, list, raw))) return { variant, raw }; }
  return null;
}
/** Why a piece waits for his own yes also with "Publicar solo" on, in plain Spanish. Null = it may go by itself. */
export function kongStandingProblem(row: KongRow, look: { now: number; agenda: readonly KongEvent[]; siblings: readonly KongRow[]; clips: ReadonlySet<string>; connected: (network: KongNetwork) => boolean; /** What others put on the same channel that day. */ others?: (row: Pick<KongRow, "slotAt">, network: KongNetwork) => number }): string | null {
  if (row.touched) return "La cambiaste tú, así que espera tu sí."; if (row.state !== "waiting_owner" || !row.media) return "Todavía no está lista."; if (kongTooEarly(row)) return "Esa red todavía no ha empezado.";
  if (row.kind === "real_video" && !(row.clipId && look.clips.has(row.clipId))) return "Lleva un video que no has revisado.";
  const facts = kongFacts(row.events, row.guestlistFor, isKongWeek(row)), rules = [...kongCaptionProblems(row.caption, row.hashtags, facts), ...(row.youtubeTitle ? kongYoutubeTitleProblems(row.youtubeTitle, facts) : [])]; if (rules.length) return rules[0]; if (!kongFromTemplate(row)) return "El texto no es el que escribe el equipo.";
  const untrue = kongChanged(row, look.agenda); if (untrue) return untrue; if (!row.networks.some(look.connected)) return "La cuenta de KONG no está conectada.";
  if (Date.parse(row.slotAt) < look.now + KONG_NOTICE_MS) return "Falta poco para su hora: solo sale si la apruebas tú.";
  const full = row.networks.find(network => look.siblings.filter(other => other.id !== row.id && other.day === row.day && other.networks.includes(network) && ["approved", "queued", "published"].includes(other.state)).length + (look.others?.(row, network) ?? 0) >= dailyMax(network)); return full ? "Ese día ya salen todas las que caben en esa red." : null;
}

/** On Facebook a night can have its photo and its video: the photo takes the other text, so that nobody reads the same one twice. */
export const kongOtherText = (row: Pick<KongRow, "lane" | "events" | "eventIds" | "guestlistFor" | "caption">, rows: readonly { lane: string; eventIds: string[]; caption: string }[], usual: KongVariant): KongVariant => {
  const text = (variant: KongVariant) => kongCaption(row.events, row.guestlistFor, variant).caption, twins = rows.filter(other => other.lane[0] === (row.lane.startsWith("p") ? "v" : "p") && other.eventIds.join() === row.eventIds.join()).map(other => other.caption), first: KongVariant = row.lane.startsWith("p") === (usual === "a") ? "b" : "a";
  return twins.includes(text(first)) ? first === "a" ? "b" : "a" : first;
};

/** This week, and from Friday also the next one. */
export const kongWeeks = (now: number) => { const monday = kongMonday(kongDay(now)), friday = kongTime(kongAddDays(monday, 4), "00:00"); return now >= friday ? [monday, kongAddDays(monday, 7)] : [monday]; };

/** Why a piece is no longer true, or null. Only for a whole reading of KONG: an event that is not there is not there. */
export function kongChanged(row: Pick<KongRow, "events" | "guestlistFor"> & Partial<Pick<KongRow, "kind" | "format">>, agenda: readonly KongEvent[]): string | null {
  const file = (url: string | null) => url && url.split("?")[0] + (/[?&]url=([^&]+)/.exec(url)?.[1] ?? "");
  for (const was of row.events) {
    // The agenda of a week says the guestlist of each night.
    const who = row.kind === "real_video" && row.format === "week" ? was.guestlistFor : row.guestlistFor;
    const is = kongNightIn(agenda, was);
    if (!is) return `KONG ya no muestra «${was.title}».`; if (was.hourKnown && !is.hourKnown) return `KONG ya no confirma la hora de «${was.title}».`; if (is.startsAt !== was.startsAt) return `KONG cambió la fecha o la hora de «${was.title}».`; if (is.venue.toLowerCase() !== was.venue.toLowerCase() || is.title.toLowerCase() !== was.title.toLowerCase()) return `KONG cambió el nombre o el local de «${was.title}».`;
    if (who && is.guestlistFor !== who && !is.alsoFor?.includes(who)) return `La guestlist de «${was.title}» cambió en KONG.`; if (is.soldOut && !is.guestlistFor) return `«${was.title}» está agotado.`; if (![is.flyerUrl, ...is.sameFlyers ?? []].some(url => file(url) === file(was.flyerUrl))) return `KONG cambió el flyer de «${was.title}».`;
  }
  return null;
}

// ---- One change at a time ----
export const KONG_VARIABLES: KongVariable[] = ["caption", "time"];
/** `variable`: the text or the hour, or "format:" and the network, with the kind of video that won there, "maybe:" and the one that only seems better, or "none". */
export type KongDecision = { variable: string; winner: string; decidedAt: string };
const arms = (decisions: readonly KongDecision[]) => decisions.filter((row): row is KongDecision & { variable: "caption" | "time"; winner: KongVariant } => (row.variable === "caption" || row.variable === "time") && (row.winner === "a" || row.winner === "b"));
/** Who won in each network, who only seems better, and every one that won some time. */
export function kongLeads(decisions: readonly KongDecision[]): { leads: KongLeads; hints: KongLeads; led: Partial<Record<KongNetwork, KongFormat[]>> } { const leads: KongLeads = {}, hints: KongLeads = {}, led: Partial<Record<KongNetwork, KongFormat[]>> = {}; for (const network of KONG_SOCIAL_NETWORKS) for (const row of decisions.filter(item => item.variable === `format:${network}`)) { delete leads[network]; delete hints[network]; if (row.winner === "none") continue; if (row.winner.startsWith("maybe:")) { hints[network] = row.winner.slice(6) as KongFormat; continue; } leads[network] = row.winner as KongFormat; led[network] = [...new Set([...led[network] ?? [], leads[network]!])]; } return { leads, hints, led }; }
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
