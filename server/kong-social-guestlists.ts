// A guestlist that opens is news for "Redes KONG". Pure rules, no AI: which pieces that have not gone out are made again to say
// it, which one gives its place to it, and which half of Instagram goes without a song. Nothing that the owner approved with a
// tap, changed or already scheduled is ever in what this answers.
import { kongClub, kongDay, kongFormatOf, kongMonday, kongTime, kongAddDays, kongTitle, kongTooEarly, type KongEvent, type KongFormat, type KongGuestlistCount, type KongSound } from "@shared/kong-social";
import { chooseKongFormat, chooseKongSound, kongInCharge } from "./kong-social-formats";
import { AHEAD_DAYS, isKongWeek, kongFacebookFull, isWeekend, kongChanged, KONG_DAILY_MAX, KONG_FAMILIES, kongListKind, KONG_NOTICE_MS, kongOtherText, kongPostable, kongScore, kongSongFor, kongTemplateOf, KONG_TIMES, kongNightIn, kongSameNights, kongToldByHand, kongUse, kongVacant, kongWords, PHOTO_TIMES, ROUNDUP_MAX, type KongDraft, type KongPlanInput, type KongRow } from "./kong-social-plan";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** To make a file again and still show it to him with enough time. A piece nearer than this stays as it is: what it says is still true. */
export const KONG_REMAKE_MS = KONG_NOTICE_MS + HOUR;
/** A guestlist is news the first day. After that it is enough that some piece says it before the night. */
const NEWS_MS = DAY, SOON_MS = 30 * HOUR, LIST_FROM = 3;
/** Everything that is open in one night, under each of its numbers. */
export const kongOpenings = (event: KongEvent) => [event.id, ...event.sameIds ?? []].flatMap(id => [event.guestlistFor, ...event.alsoFor ?? []].filter(who => !!who).map(guestlistFor => kongOpening({ id, guestlistFor })));
export const kongOpening = (event: Pick<KongEvent, "id" | "guestlistFor">) => `${event.id}|${event.guestlistFor}`;
/** What becomes of a piece that has not gone out. Its place (day, hour, networks) never changes. */
export type KongRemake = Pick<KongDraft, "events" | "eventIds" | "venue" | "guestlistFor" | "caption" | "hashtags" | "youtubeTitle" | "kind" | "format" | "clipId" | "look" | "experiment" | "sound" | "news" | "design">;
export type KongGuestlistPlan = { moves: { id: string; revision: number; to: KongRemake }[]; fresh: KongDraft[]; sounds: { id: string; revision: number; sound: KongSound }[] };
export type KongGuestlistInput = Omit<KongPlanInput, "weekOf"> & { /** When each open guestlist was seen for the first time. 0 = it was already open. */ opened: ReadonlyMap<string, number> };

/** Made by the team, not out yet, and his hand is not in it. */
export const kongRemakeable = (row: KongRow, now: number) => !row.touched && !(Date.parse(row.renderUntil ?? "") > now) && (["needs_media", "waiting_owner"].includes(row.state) || (["approved", "queued"].includes(row.state) && row.approvedBy === "standing" && row.byHand !== "scheduled"));

/** All at once: what the next visit would still add to a piece of this one goes in now, so that no file is made twice. */
export function planKongGuestlists(given: KongGuestlistInput): KongGuestlistPlan {
  const input = { ...given, rows: kongSameNights(given.rows, given.agenda) };
  const first = lookOnce(input), moves = new Map(first.moves.map(move => [move.id, move])), fresh = first.fresh.map((draft, index) => ({ id: `new-${index}`, draft }));
  for (let turn = 0; turn < 3; turn++) {
    const rows = input.rows.map(row => { const move = moves.get(row.id); return move ? { ...row, ...move.to, sound: move.to.sound ?? row.sound } : row; }).concat(fresh.map(({ id, draft }) => ({ ...draft, id, revision: 1, state: "needs_media", media: null, media4k: null, song: null, withSong: false, byHand: null }) as KongRow)), next = lookOnce({ ...input, rows }); if (!next.moves.length && !next.fresh.length) break;
    for (const move of next.moves) { const made = fresh.find(item => item.id === move.id); if (made) made.draft = { ...made.draft, ...move.to }; else moves.set(move.id, { ...move, revision: input.rows.find(row => row.id === move.id)!.revision }); }
    for (const draft of next.fresh) fresh.push({ id: `new-${fresh.length}`, draft });
  }
  return { moves: [...moves.values()], fresh: fresh.map(item => item.draft), sounds: first.sounds.filter(row => !moves.has(row.id)) };
}
function lookOnce(input: KongGuestlistInput): KongGuestlistPlan {
  const { now, agenda } = input, earliest = now + KONG_REMAKE_MS, moves = new Map<string, { id: string; revision: number; to: KongRemake }>(), fresh: KongDraft[] = [], sounds: KongGuestlistPlan["sounds"] = [];
  // `live`: the week as it will be after each step, so that two guestlists never take the same place.
  let live: (KongRow | KongDraft)[] = [...input.rows]; const own = (row: KongRow | KongDraft): row is KongRow => "id" in row, standing = (row: KongRow | KongDraft) => !own(row) || !kongVacant(row);
  const free = (row: KongRow | KongDraft): row is KongRow => own(row) && kongRemakeable(row, now) && !kongTooEarly(row) && Date.parse(row.slotAt) >= earliest && row.events.every(event => Date.parse(event.startsAt) > now);
  const keep = (row: KongRow): KongRemake => ({ events: row.events, eventIds: row.eventIds, venue: row.venue, guestlistFor: row.guestlistFor, caption: row.caption, hashtags: row.hashtags, youtubeTitle: row.youtubeTitle, kind: row.kind, format: kongFormatOf(row), clipId: row.clipId, look: row.look, experiment: row.experiment, sound: row.sound, news: row.news, design: row.design });
  const move = (row: KongRow, to: KongRemake) => { moves.set(row.id, { id: row.id, revision: row.revision, to }); live = live.map(old => own(old) && old.id === row.id ? { ...row, ...to } : old); };
  const today = (event: KongEvent) => kongNightIn(agenda, event), since = (event: KongEvent) => Math.min(...[event.id, ...event.sameIds ?? []].map(id => input.opened.get(kongOpening({ id, guestlistFor: event.guestlistFor })) ?? now));
  // With two guestlists in one night, a piece that says the other one is enough; unless this one opened later, and then it is told.
  const tells = (row: KongRow | KongDraft, event: KongEvent) => row.guestlistFor === event.guestlistFor || (since(event) === 0 && !!row.guestlistFor && !!event.alsoFor?.includes(row.guestlistFor));

  // 1. The pieces of a night whose guestlist opened say it, in the same place. Also the ones whose title repeats its date or its club.
  for (const row of live.filter(free)) { if (kongChanged(row, agenda)) continue; const is = row.events.map(today) as KongEvent[], who = is[0].guestlistFor, all = is.every(event => event.guestlistFor === who), opens = !row.guestlistFor && all && !!who, written = kongTemplateOf(row), old = !!written?.raw && row.events.some(event => kongTitle(event) !== event.title);
    // The agenda of a week says it next to that night.
    if (isKongWeek(row)) { const words = written && is.some((event, i) => event.guestlistFor !== row.events[i].guestlistFor) && kongWords(is, null, row.networks.includes("youtube"), written.variant, "week"); if (words) move(row, { ...keep(row), ...words }); continue; }
    if (!written || (!opens && !old)) continue; const words = kongWords(opens ? is : row.events, opens ? who : row.guestlistFor, row.networks.includes("youtube"), written.variant, kongListKind(row)); if (words) move(row, { ...keep(row), ...words }); }

  // 2. What no piece says yet, or has just opened, goes out in the next good place of each network.
  const open = agenda.filter(event => event.guestlistFor && kongPostable(event) && Date.parse(event.startsAt) > earliest + HOUR && Date.parse(event.startsAt) <= now + AHEAD_DAYS * DAY).sort((a, b) => kongDay(a.startsAt).localeCompare(kongDay(b.startsAt)) || kongClub(a.venue).rank - kongClub(b.venue).rank || a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
  for (const { lane, networks, kind } of KONG_FAMILIES) {
    const mine = () => live.filter(row => row.lane.startsWith(lane)), says = (event: KongEvent) => mine().filter(row => row.eventIds.includes(event.id) && tells(row, event) && (standing(row) || (own(row) && row.state === "rejected")));
    const due = open.filter(event => { const said = says(event), seen = since(event); return !said.length || (seen > now - NEWS_MS && !said.some(row => row.news || Date.parse(row.slotAt) <= now + SOON_MS)); });
    // A night that he said no to is never put in a list; if its guestlist opens later it can be told alone, as before.
    const no = new Set(mine().filter(row => own(row) && row.state === "rejected" && row.eventIds.length === 1).map(row => row.eventIds[0])), groups: KongEvent[][] = [];
    for (const who of ["ladies", "everyone", "men"] as const) { let pool = due.filter(event => event.guestlistFor === who && !no.has(event.id)); const alone = due.filter(event => event.guestlistFor === who && no.has(event.id));
      if (lane !== "p") { // One that is already being prepared takes in the ones that opened a little later.
        const before = mine().find((row): row is KongRow => free(row) && !!row.news && row.guestlistFor === who && row.kind !== "real_video" && row.events.length < ROUNDUP_MAX); const latest = Math.max(0, ...(before?.events ?? []).map(event => input.opened.get(kongOpening(event)) ?? 0)), room = before ? pool.filter(event => Date.parse(event.startsAt) > Date.parse(before.slotAt) + HOUR && (!says(event).length || (input.opened.get(kongOpening(event)) ?? now) > latest)).slice(0, ROUNDUP_MAX - before.events.length) : [];
        if (before && room.length) { const to = told(before, [...before.events, ...room], true); if (to) { move(before, to); pool = pool.filter(event => !room.includes(event)); } }
        if (pool.length >= LIST_FROM) { const parts = Math.ceil(pool.length / ROUNDUP_MAX); for (let i = 0, at = 0; i < parts; i++) { const size = Math.ceil((pool.length - at) / (parts - i)); groups.push(pool.slice(at, at + size)); at += size; } pool = []; } }
      groups.push(...[...pool, ...alone].map(event => [event])); }
    groups.sort((a, b) => a[0].startsAt.localeCompare(b[0].startsAt));
    for (const group of groups) {
      const until = Math.min(...group.map(event => Date.parse(event.startsAt))) - HOUR, hours = lane === "p" ? PHOTO_TIMES : KONG_TIMES[input.defaults.time], places: { slot: number; day: string; position: number; row: KongRow | null }[] = [];
      for (let day = kongDay(now); kongTime(day, "00:00") < until && places.length < 60; day = kongAddDays(day, 1)) { const there = mine().filter(row => row.day === day && standing(row));
        // Two lists that he refused are not followed by a third one that day.
        if (group.length > 1 && mine().some(row => own(row) && row.day === day && row.state === "rejected" && row.eventIds.length > 1)) continue;
        hours.forEach((hour, position) => { const slot = kongTime(day, hour), row = there.find(item => item.lane === `${lane}${position}`) ?? null; if (slot < earliest || slot > until || kongTooEarly({ networks, slotAt: new Date(slot).toISOString() })) return;
          if (!row) { if (lane === "p" && kongFacebookFull(live, day)) return; if (there.length < (lane === "p" ? PHOTO_TIMES.length : KONG_DAILY_MAX)) places.push({ slot, day, position, row: null }); } else if (free(row) && !row.guestlistFor && !row.news && row.kind !== "real_video" && !moves.get(row.id)?.to.guestlistFor) places.push({ slot: Date.parse(row.slotAt), day, position, row }); }); }
      places.sort((a, b) => a.slot - b.slot); const near = places.filter(place => place.slot <= places[0].slot + DAY), worth = (row: KongRow, slot: number) => Math.min(...row.events.map(event => kongScore(event, slot)));
      // In the first day that has one: an empty place, or the one of the piece that matters least.
      const place = near.find(item => !item.row) ?? near.sort((a, b) => worth(b.row!, b.slot) - worth(a.row!, a.slot) || a.slot - b.slot)[0];
      // What some piece already says later on is only worth saying again while it is news.
      if (group.every(event => says(event).length) && !(place && place.slot <= now + SOON_MS)) continue;
      if (place) { const draft = compose(place, group); if (draft) { if (place.row) { const { weekOf: _week, day: _day, lane: _lane, slotAt: _slot, networks: _networks, ...to } = draft; move(place.row, { ...to, sound: draft.sound ?? place.row.sound }); } else { fresh.push(draft); live.push(draft); } continue; } }
      // No plain piece left to give its place: it goes together with another guestlist of the same kind.
      if (lane === "p" || group.some(event => no.has(event.id))) continue; const host = mine().filter(free).filter(row => row.guestlistFor === group[0].guestlistFor && row.kind !== "real_video" && row.events.length + group.length <= ROUNDUP_MAX && Date.parse(row.slotAt) <= until).sort((a, b) => a.slotAt.localeCompare(b.slotAt))[0], to = host && told(host, [...host.events, ...group], true); if (host && to) move(host, to);
    }
    function told(row: KongRow, nights: KongEvent[], news: boolean): KongRemake | null { const events = [...new Map(nights.map(event => [event.id, today(event) ?? event])).values()].sort((a, b) => a.startsAt.localeCompare(b.startsAt)), words = kongWords(events, row.guestlistFor, row.networks.includes("youtube"), "a", "open"); return words && { ...keep(row), ...words, kind: "flyer_video", format: "list", clipId: null, experiment: undefined, news }; }
    function compose(place: { slot: number; day: string; position: number }, group: KongEvent[]): KongDraft | null {
      const events = [...group].sort((a, b) => a.startsAt.localeCompare(b.startsAt)), turn = Math.round(Date.parse(`${place.day}T12:00:00Z`) / DAY) * 3 + place.position, weekOf = kongMonday(place.day), inCharge = kongInCharge(networks, turn), lead = input.leads[inCharge] ?? null;
      const uses = [...input.history, ...live].filter(row => row.lane.startsWith(lane) && standing(row)).map(kongUse), able: KongFormat[] = ["animated", ...(lane === "t" || (lane === "v" && kongSongFor({ events }, input.songs)) ? ["still" as const] : []), "short", "hook"];
      const format: KongFormat = lane === "p" ? "photo" : events.length > 1 ? "list" : chooseKongFormat({ at: place.slot, weekOf, hour: place.position, club: kongClub(events[0].venue).tag, weekend: isWeekend(place.day) }, able, uses, turn, lead ?? input.hints?.[inCharge] ?? null, input.led[inCharge] ?? [], !!lead);
      // The photo of Facebook never repeats the text of the video.
      const words = kongWords(events, events[0].guestlistFor, lane === "v", lane === "p" ? kongOtherText({ lane, events, eventIds: events.map(event => event.id), guestlistFor: events[0].guestlistFor, caption: "" }, live, input.defaults.caption) : "a", events.length > 1 ? "open" : false);
      // On Instagram it goes by itself: news does not wait for somebody to put a song.
      return words && { weekOf, day: place.day, lane: `${lane}${place.position}`, slotAt: new Date(place.slot).toISOString(), networks: [...networks], kind, format, ...words, clipId: null, look: turn + Math.floor(turn / 4), news: true, ...(lane === "i" ? { sound: "none" as const } : {}) };
    }
  }

  // 3. The pieces of Instagram that were planned before there was a choice: one half and the other. Only the way out changes, not the file.
  const reels = input.rows.filter(row => row.lane.startsWith("i") && !row.sound && free(row) && !moves.has(row.id)).sort((a, b) => a.slotAt.localeCompare(b.slotAt)), chosen = [...input.history, ...live].filter(row => row.lane.startsWith("i") && standing(row) && row.sound).map(kongUse);
  for (const row of reels) { const use = kongUse(row), sound: KongSound = use.format === "still" ? "song" : chooseKongSound(use, chosen, Math.round(Date.parse(`${row.day}T12:00:00Z`) / DAY) * 3 + use.hour); chosen.push({ ...use, sound }); sounds.push({ id: row.id, revision: row.revision, sound }); }
  return { moves: [...moves.values()], fresh, sounds };
}

/** For the screen: how many guestlists are open that week and how many have a post that says it, out or on its way. */
export function countKongGuestlists(input: { now: number; weekOf: string; agenda: readonly KongEvent[]; rows: readonly KongRow[] }): KongGuestlistCount {
  const { now, weekOf } = input, rows = kongSameNights(input.rows, input.agenda), end = kongAddDays(weekOf, 6), open = input.agenda.filter(event => event.guestlistFor && Date.parse(event.startsAt) > now && kongDay(event.startsAt) >= weekOf && kongDay(event.startsAt) <= end), said = (event: KongEvent) => kongToldByHand(event) || rows.some(row => !kongVacant(row) && row.state !== "failed" && row.eventIds.includes(event.id) && (row.guestlistFor === event.guestlistFor || (!!row.guestlistFor && !!event.alsoFor?.includes(row.guestlistFor))));
  const missing = open.filter(event => !said(event)).map(event => `${kongTitle(event)} en ${event.venue}${!event.flyerUrl ? ": KONG no tiene su flyer" : !event.artists.length ? ": KONG no dice quién toca" : ""}`), friday = kongAddDays(weekOf, 4), day = kongDay(now);
  const empty = day >= kongAddDays(weekOf, 2) && day <= end && !open.some(event => kongDay(event.startsAt) >= friday), plain = (text: string) => Number(text.slice(8));
  return { open: open.length, posted: open.length - missing.length, missing, ...(empty ? { warning: `KONG no tiene ninguna guestlist abierta para este fin de semana (del ${plain(friday)} al ${plain(end)}). Cuando abras alguna en la app, le hago su post.` } : {}) };
}
